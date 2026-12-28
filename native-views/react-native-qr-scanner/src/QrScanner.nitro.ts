import type {
  HybridView,
  HybridViewMethods,
  HybridViewProps,
} from 'react-native-nitro-modules';
import type { QrDetectedSymbol } from './symbols';

/** A one-shot focus request in normalized, visible preview coordinates. */
export interface QrFocusRequest {
  id: number;
  x: number;
  y: number;
}

/**
 * Camera preview plus live QR detection. Native code only reports raw frame
 * text (or whole-frame symbols when `multiSymbol` is enabled); mode handling
 * and BC-UR assembly run in JS through `./ur`, so every platform shares one
 * session implementation.
 */
export interface QrScannerProps extends HybridViewProps {
  /**
   * True runs the camera. False stops capture and preview and releases the
   * camera. Each false -> true starts a new capture generation.
   */
  active: boolean;
  /**
   * `QrCameraInfo.id` of the camera to use. Unset, or an id that is no longer
   * connected, uses the default (back) camera. Changing it while active
   * switches cameras in a new capture generation.
   */
  cameraId?: string;
  /**
   * When true, emit whole-frame symbols with normalized visible-view
   * coordinates via `onFrameSymbols` without splitting through the 1 s repeat
   * gate. Toggling while active takes effect on the next frame without
   * restarting the camera session. Default false.
   */
  multiSymbol?: boolean;
  /**
   * When true, freeze the last rendered preview frame, pause detection
   * dispatch, and disable tap/pinch gestures while keeping the camera session
   * alive for zero-black-flash resume. Default false.
   */
  frozen?: boolean;
  /** Apply a new request after the live view resumes. IDs increase per view. */
  focusRequest?: QrFocusRequest;
  /** A live native tap, whether or not camera focus is supported. */
  onPreviewTap?: (generation: number) => void;
  /** The capture is ready. The ID identifies the device actually opened. */
  onReady?: (generation: number, cameraId: string) => void;
  /**
   * Text of each QR symbol seen. Repeats of the same text within one
   * generation may be suppressed natively; JS dedupes anyway.
   */
  onFrameText?: (text: string, generation: number) => void;
  /**
   * Whole-frame symbols in normalized visible preview coordinates (`[0, 1]`,
   * top-left origin) when `multiSymbol` is enabled.
   */
  onFrameSymbols?: (symbols: QrDetectedSymbol[], generation: number) => void;
  /**
   * Capture failure. `code` is one of `permission-denied`, `no-camera`,
   * `camera-busy`, `decoder-unavailable`.
   */
  onError?: (code: string, message: string, generation: number) => void;
}

export interface QrScannerMethods extends HybridViewMethods {
  /** Observe the ready camera's actual torch state. Pass undefined to detach. */
  setTorchListener(
    listener?: (
      generation: number,
      available: boolean,
      enabled: boolean
    ) => void
  ): void;
  /** Only the current, ready generation can turn on its back camera's torch. */
  setTorch(generation: number, enabled: boolean): void;
}

export type QrScanner = HybridView<QrScannerProps, QrScannerMethods>;
