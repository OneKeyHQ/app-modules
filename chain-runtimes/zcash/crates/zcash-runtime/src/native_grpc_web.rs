//! Native streaming gRPC-Web transport backed by `reqwest` (`rustls` + HTTP/2).
//!
//! OneKey's built-in and custom Zcash lightwalletd nodes expose gRPC-Web
//! (`application/grpc-web+proto`, `x-grpc-web: 1`) over HTTPS. Using gRPC-Web on
//! native keeps 100% endpoint parity with Web/Extension while gaining native TLS,
//! OS proxy support, HTTP/2 multiplexing, and zero JS/WebView hopping.

use std::{
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, RwLock,
    },
    task::{Context, Poll},
};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine};
use bytes::{Buf, BufMut, Bytes, BytesMut};
use futures_util::Stream;
use http::{
    header::{HeaderName, HeaderValue, ACCEPT, CONTENT_TYPE},
    HeaderMap, Request, Response,
};
use http_body::{Body as HttpBody, Frame};
use http_body_util::BodyExt;
use tonic::body::Body as TonicBody;
use tower_service::Service;

const GRPC_WEB_TRAILER_BIT: u8 = 0x80;
const GRPC_FRAME_HEADER_LEN: usize = 5;

static PROXY_URL: RwLock<Option<String>> = RwLock::new(None);
static PROXY_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Configures an optional OS/user HTTP/HTTPS/SOCKS proxy URL for native gRPC-Web calls.
/// Bumps the proxy generation so live `GrpcWebClient` instances rebuild their HTTP pool lazily.
pub fn set_proxy_url(url: Option<String>) {
    let normalized = url.filter(|u| !u.trim().is_empty());
    if let Ok(mut guard) = PROXY_URL.write() {
        if *guard != normalized {
            *guard = normalized;
            PROXY_GENERATION.fetch_add(1, Ordering::AcqRel);
        }
    }
}

fn build_reqwest_client() -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(30))
        .pool_idle_timeout(std::time::Duration::from_secs(60));
    if let Some(proxy_url) = PROXY_URL.read().ok().and_then(|g| g.clone()) {
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
            builder = builder.proxy(proxy);
        }
    }
    builder.build().unwrap_or_default()
}

#[derive(Debug, thiserror::Error)]
pub enum GrpcWebError {
    #[error("request body error: {0}")]
    RequestBody(String),
    #[error("http error: {0}")]
    Http(#[from] http::Error),
    #[error("network error: {0}")]
    Reqwest(#[from] reqwest::Error),
    #[error("invalid grpc-web response: {0}")]
    Protocol(String),
}

#[derive(Debug, Clone)]
pub struct GrpcWebClient {
    base_url: String,
    client: Arc<RwLock<(u64, reqwest::Client)>>,
}

impl GrpcWebClient {
    pub fn new(base_url: String) -> Self {
        let gen = PROXY_GENERATION.load(Ordering::Acquire);
        Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            client: Arc::new(RwLock::new((gen, build_reqwest_client()))),
        }
    }

    fn current_client(&self) -> reqwest::Client {
        let target_gen = PROXY_GENERATION.load(Ordering::Acquire);
        if let Ok(guard) = self.client.read() {
            if guard.0 == target_gen {
                return guard.1.clone();
            }
        }
        let rebuilt = build_reqwest_client();
        if let Ok(mut guard) = self.client.write() {
            *guard = (target_gen, rebuilt.clone());
        }
        rebuilt
    }
}

impl Service<Request<TonicBody>> for GrpcWebClient {
    type Response = Response<GrpcWebResponseBody>;
    type Error = GrpcWebError;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, request: Request<TonicBody>) -> Self::Future {
        let url = format!("{}{}", self.base_url, request.uri());
        let client = self.current_client();

        Box::pin(async move {
            let (parts, body) = request.into_parts();
            let req_bytes = body
                .collect()
                .await
                .map_err(|e| GrpcWebError::RequestBody(e.to_string()))?
                .to_bytes();

            let mut headers = HeaderMap::new();
            headers.insert(
                CONTENT_TYPE,
                HeaderValue::from_static("application/grpc-web+proto"),
            );
            headers.insert(
                ACCEPT,
                HeaderValue::from_static("application/grpc-web+proto"),
            );
            headers.insert(
                HeaderName::from_static("x-grpc-web"),
                HeaderValue::from_static("1"),
            );
            for (name, value) in &parts.headers {
                if name != CONTENT_TYPE && name != ACCEPT {
                    headers.insert(name.clone(), value.clone());
                }
            }

            let resp = client.post(&url).headers(headers).body(req_bytes).send().await?;
            let status = resp.status();
            let resp_headers = resp.headers().clone();

            let is_base64 = resp_headers
                .get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("application/grpc-web-text"));

            let mut builder = Response::builder().status(status);
            for (name, value) in &resp_headers {
                if name == CONTENT_TYPE {
                    // Tonic expects an `application/grpc*` content-type header on the response.
                    builder = builder.header(CONTENT_TYPE, HeaderValue::from_static("application/grpc"));
                } else {
                    builder = builder.header(name, value);
                }
            }

            let stream: ByteStream = Box::pin(resp.bytes_stream());
            let body = GrpcWebResponseBody::new(stream, is_base64);
            Ok(builder.body(body)?)
        })
    }
}

type ByteStream = Pin<Box<dyn Stream<Item = Result<Bytes, reqwest::Error>> + Send>>;

pub struct GrpcWebResponseBody {
    stream: ByteStream,
    is_base64: bool,
    raw_b64: BytesMut,
    buf: BytesMut,
    eof: bool,
    done: bool,
}

impl GrpcWebResponseBody {
    fn new(stream: ByteStream, is_base64: bool) -> Self {
        Self {
            stream,
            is_base64,
            raw_b64: BytesMut::new(),
            buf: BytesMut::new(),
            eof: false,
            done: false,
        }
    }

    fn push_chunk(&mut self, chunk: Bytes) -> Result<(), GrpcWebError> {
        if !self.is_base64 {
            self.buf.put(chunk);
            return Ok(());
        }
        for &b in &chunk {
            if !b.is_ascii_whitespace() {
                self.raw_b64.put_u8(b);
            }
        }
        let decodable = (self.raw_b64.len() / 4) * 4;
        if decodable > 0 {
            let slice = self.raw_b64.split_to(decodable);
            let decoded = BASE64_STANDARD
                .decode(&slice)
                .map_err(|e| GrpcWebError::Protocol(format!("invalid base64 chunk: {e}")))?;
            self.buf.put_slice(&decoded);
        }
        Ok(())
    }

    fn try_pop_frame(&mut self) -> Result<Option<Frame<Bytes>>, GrpcWebError> {
        if self.buf.len() < GRPC_FRAME_HEADER_LEN {
            return Ok(None);
        }
        let flag = self.buf[0];
        let payload_len =
            u32::from_be_bytes([self.buf[1], self.buf[2], self.buf[3], self.buf[4]]) as usize;
        let total_len = GRPC_FRAME_HEADER_LEN
            .checked_add(payload_len)
            .ok_or_else(|| GrpcWebError::Protocol("frame length overflow".to_owned()))?;

        if self.buf.len() < total_len {
            return Ok(None);
        }

        if (flag & GRPC_WEB_TRAILER_BIT) != 0 {
            self.buf.advance(GRPC_FRAME_HEADER_LEN);
            let trailer_bytes = self.buf.split_to(payload_len);
            let trailers = parse_trailers(&trailer_bytes)?;
            self.done = true;
            return Ok(Some(Frame::trailers(trailers)));
        }

        let data_frame = self.buf.split_to(total_len).freeze();
        Ok(Some(Frame::data(data_frame)))
    }
}

fn parse_trailers(bytes: &[u8]) -> Result<HeaderMap, GrpcWebError> {
    let text = std::str::from_utf8(bytes)
        .map_err(|e| GrpcWebError::Protocol(format!("non-utf8 trailers: {e}")))?;
    let mut map = HeaderMap::new();
    for line in text.split("\r\n") {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((name, value)) = trimmed.split_once(':') else {
            return Err(GrpcWebError::Protocol(format!(
                "malformed trailer line: {trimmed}"
            )));
        };
        let header_name = HeaderName::from_bytes(name.trim().to_ascii_lowercase().as_bytes())
            .map_err(|e| GrpcWebError::Protocol(format!("invalid trailer name: {e}")))?;
        let header_value = HeaderValue::from_str(value.trim())
            .map_err(|e| GrpcWebError::Protocol(format!("invalid trailer value: {e}")))?;
        map.append(header_name, header_value);
    }
    Ok(map)
}

impl HttpBody for GrpcWebResponseBody {
    type Data = Bytes;
    type Error = GrpcWebError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let this = self.as_mut().get_mut();
        if this.done {
            return Poll::Ready(None);
        }

        loop {
            match this.try_pop_frame() {
                Ok(Some(frame)) => return Poll::Ready(Some(Ok(frame))),
                Ok(None) => {}
                Err(e) => {
                    this.done = true;
                    return Poll::Ready(Some(Err(e)));
                }
            }

            if this.eof {
                this.done = true;
                if !this.buf.is_empty() || !this.raw_b64.is_empty() {
                    return Poll::Ready(Some(Err(GrpcWebError::Protocol(
                        "truncated grpc-web frame at EOF".to_owned(),
                    ))));
                }
                return Poll::Ready(None);
            }

            match this.stream.as_mut().poll_next(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Some(Ok(chunk))) => {
                    if let Err(e) = this.push_chunk(chunk) {
                        this.done = true;
                        return Poll::Ready(Some(Err(e)));
                    }
                }
                Poll::Ready(Some(Err(e))) => {
                    this.done = true;
                    return Poll::Ready(Some(Err(GrpcWebError::Reqwest(e))));
                }
                Poll::Ready(None) => {
                    this.eof = true;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_frame(flag: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(5 + payload.len());
        out.push(flag);
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    #[tokio::test]
    async fn decodes_split_data_and_trailer_frames() {
        let mut wire = Vec::new();
        wire.extend_from_slice(&encode_frame(0x00, b"hello"));
        wire.extend_from_slice(&encode_frame(0x00, b"world!"));
        wire.extend_from_slice(&encode_frame(
            GRPC_WEB_TRAILER_BIT,
            b"grpc-status:0\r\ngrpc-message:\r\n",
        ));

        // Feed 3 bytes at a time to exercise arbitrary TCP chunk boundaries.
        let chunks: Vec<Result<Bytes, reqwest::Error>> = wire
            .chunks(3)
            .map(|c| Ok(Bytes::copy_from_slice(c)))
            .collect();
        let stream: ByteStream = Box::pin(futures_util::stream::iter(chunks));
        let mut body = GrpcWebResponseBody::new(stream, false);

        let f1 = body.frame().await.unwrap().unwrap();
        assert_eq!(f1.into_data().unwrap().as_ref(), &encode_frame(0x00, b"hello"));

        let f2 = body.frame().await.unwrap().unwrap();
        assert_eq!(f2.into_data().unwrap().as_ref(), &encode_frame(0x00, b"world!"));

        let f3 = body.frame().await.unwrap().unwrap();
        let trailers = f3.into_trailers().unwrap();
        assert_eq!(trailers.get("grpc-status").unwrap(), "0");

        assert!(body.frame().await.is_none());
    }

    #[tokio::test]
    async fn decodes_base64_grpc_web_text_response() {
        let mut wire = Vec::new();
        wire.extend_from_slice(&encode_frame(0x00, b"abc"));
        wire.extend_from_slice(&encode_frame(GRPC_WEB_TRAILER_BIT, b"grpc-status:0\r\n"));
        let b64 = BASE64_STANDARD.encode(&wire);

        let chunks: Vec<Result<Bytes, reqwest::Error>> = b64
            .as_bytes()
            .chunks(5)
            .map(|c| Ok(Bytes::copy_from_slice(c)))
            .collect();
        let stream: ByteStream = Box::pin(futures_util::stream::iter(chunks));
        let mut body = GrpcWebResponseBody::new(stream, true);

        let f1 = body.frame().await.unwrap().unwrap();
        assert_eq!(f1.into_data().unwrap().as_ref(), &encode_frame(0x00, b"abc"));

        let f2 = body.frame().await.unwrap().unwrap();
        assert_eq!(f2.into_trailers().unwrap().get("grpc-status").unwrap(), "0");
    }
}
