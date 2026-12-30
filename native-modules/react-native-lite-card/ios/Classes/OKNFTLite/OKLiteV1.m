//
//  OKLiteV1.m
//  OneKeyWallet
//
//  Created by linleiqin on 2023/6/27.
//

#import "OKLiteV1.h"
#import "OKNFCUtility.h"
#import "OKLiteCommandModal.h"
#import "LCLogger.h"

@interface OKLiteV1()

@property (nonatomic, assign) BOOL certVerified;
@property (nonatomic, assign) BOOL inSecureChannel;

@property (nonatomic, assign) OKNFCLiteApp selectNFCApp;
@end


@implementation OKLiteV1
- (instancetype)initWithDelegate:(id<OKNFCManagerDelegate>)delegate {
  self = [super init];
  if (!self) return self;
  _delegate = delegate;
  _version = OKNFCLiteVersionV1;
  _commandTool = [[OKLiteCommandTool alloc] init];
  _commandTool.delegate = delegate;
  return self;
}

- (id<NFCISO7816Tag>)getTag {
  id<NFCISO7816Tag> tag = [self.delegate getNFCsessionTag];
  if (!tag) {
    [self.delegate endNFCSessionWithError:YES];
    return nil;
  }
  return tag;
}

- (id)cardInfo {
   if (_SN && _pinRTL && _status) {
     return @{
       @"cardVersion":@(_version == OKNFCLiteVersionV2 ? 2 : 1),
       @"hasBackup":_hasBackup ?: (id)[NSNull null],
       @"pinRetryCount":@(_pinRTL),
       @"isNewCard":@((BOOL)(_status == OKNFCLiteStatusNewCard)),
       @"serialNum":_SN
     };
   }
  return [NSNull null];
}

#pragma mark - getLiteInfo

- (void)getLiteInfo:(GetLiteInfoCallback)callback {

  OKNFCLiteStatus status = OKNFCLiteStatusError;
  self.pinRTL = 0;
  NSUInteger PinStatus = OKNFC_PIN_ERROR;

  if (![self selectNFCAppWith:OKLiteCommandGetCardSN]) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,status);
    return;
  }

  NSString *liteSN = [self getSN];
  if ([self.delegate getSessionType] == OKNFCLiteSessionTypeUpdateInfo) {
    if (!liteSN.length || ![liteSN isEqualToString:self.SN]) {
      [self.delegate endNFCSessionWithError:NO];
      callback(self,status);
      return;
    }
  }

  self.SN = liteSN;
  if (!self.SN.length || ![self verifyCert]) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,status);
    return;
  }

  PinStatus = [self getPINStatus];
  if (PinStatus == OKNFC_PIN_ERROR) {
    [self.delegate endNFCSessionWithError:NO];
    callback(self,status);
    return;
  }

  status = PinStatus == OKNFC_PIN_UNSET ? OKNFCLiteStatusNewCard : OKNFCLiteStatusActivated;
  self.status = status;
  self.pinRTL = PinStatus == OKNFC_PIN_UNSET ? 10 : PinStatus;

  if (self.version == OKNFCLiteVersionV2) {
    self.hasBackup = [self readBackupStatus];
    if (!self.hasBackup || (self.hasBackup.boolValue && status == OKNFCLiteStatusNewCard)) {
      self.status = status = OKNFCLiteStatusError;
    }
  }
  [self.delegate endNFCSessionWithError:status == OKNFCLiteStatusError];
  callback(self,status);
}

- (BOOL)syncLiteInfo {

  self.status = OKNFCLiteStatusError;
  self.hasBackup = nil;
  OKNFCLiteStatus status = OKNFCLiteStatusError;
  self.pinRTL = 0;
  NSUInteger PinStatus = OKNFC_PIN_ERROR;

  if (![self selectNFCAppWith:OKLiteCommandGetCardSN]) {
    return NO;
  }

  NSString *liteSN = [self getSN];
  self.SN = liteSN;
  if (!self.SN.length || ![self verifyCert]) {
    return NO;
  }
  PinStatus = [self getPINStatus];
  [LCLogger info:[NSString stringWithFormat:@"stage=pin_state_read readSucceeded=%d", PinStatus != OKNFC_PIN_ERROR]];
  if (PinStatus == OKNFC_PIN_ERROR) {
    self.status = OKNFCLiteStatusError;
    return NO;
  }
  status = PinStatus == OKNFC_PIN_UNSET ? OKNFCLiteStatusNewCard : OKNFCLiteStatusActivated;
  self.status = status;
  self.pinRTL = PinStatus == OKNFC_PIN_UNSET ? 10 : PinStatus;
  return YES;
}

#pragma mark - setMnemonic

- (void)setMnemonic:(NSString *)mnemonic
            withPin:(NSString *)pin
          overwrite:(BOOL)overwrite
           complete:(SetMnemonicCallback)callBack {
  id<NFCISO7816Tag> tag = [self.delegate getNFCsessionTag];

  OKNFCLiteSetMncStatus status = OKNFCLiteSetMncStatusError;

  if (![self syncLiteInfo]) {
    [self.delegate endNFCSessionWithError:YES];
    callBack(self,status);
    return;
  }

  if (self.status == OKNFCLiteStatusActivated && !overwrite) {
    [self.delegate endNFCSessionWithError:YES];
    callBack(self,status);
    return;
  }

  if (self.status == OKNFCLiteStatusNewCard) {
    [self openSecureChannel];
    [self setPin:pin];
  }

  BOOL selectNFCAppSuccess = [self selectNFCAppWith:OKLiteCommandImportMnemonic];
  BOOL openSecureChannelSuccess2 = [self openSecureChannel];

  if (selectNFCAppSuccess && openSecureChannelSuccess2) {
    OKNFCLitePINVerifyResult verifyResult = [self verifyPin:pin];
    if (verifyResult == OKNFCLitePINVerifyResultPass) {
      BOOL setMncSuccess = [self setMnc:mnemonic];
      status = setMncSuccess ? OKNFCLiteSetMncStatusSuccess : OKNFCLiteSetMncStatusError;
    } else if (verifyResult == OKNFCLitePINVerifyResultNotMatch) {
      status = OKNFCLiteSetMncStatusPinNotMatch;
    } else if (verifyResult == OKNFCLitePINVerifyResultLocked) {
      status = OKNFCLiteSetMncStatusLocked;
    }
  }
  if (status == OKNFCLiteSetMncStatusSuccess) {
    self.status = OKNFCLiteStatusActivated;
  }
  [self.delegate endNFCSessionWithError:status != OKNFCLiteSetMncStatusSuccess];
  callBack(status == OKNFCLiteSetMncStatusError ? nil : self, status);
}


#pragma mark - reset

- (void)reset:(ResetCallback)callBack {
  if (![self selectNFCAppWith:OKLiteCommandWipeCard]) {
    [self.delegate endNFCSessionWithError:YES];
    callBack(self,false,nil);
    return;
  }

  if (![self verifyCert] || ![self openSecureChannel]) {
    [self.delegate endNFCSessionWithError:YES];
    callBack(self,false,nil);
    return;
  }

  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandWipeCard version:self.version];
  modal.parseResp = true;
  __weak typeof(self) weakSelf = self;
  [self.commandTool sendCommandWithAPDU:[modal buildAPDU] modal:modal completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    [weakSelf.delegate endNFCSessionWithError:sw1 != OKNFC_SW1_OK];
    if (callBack) {
      callBack(self,sw1 == OKNFC_SW1_OK,nil);
    }
  }];
}

#pragma mark - getMnemonic

- (void)getMnemonicWithPin:(NSString *)pin complete:(GetMnemonicCallback)callback {
  OKNFCLiteGetMncStatus status = OKNFCLiteGetMncStatusError;
  if (![self syncLiteInfo]) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,nil,status);
    return;
  }

  if (self.status == OKNFCLiteStatusNewCard) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,nil,status);
    return;
  }

  BOOL selectNFCAppSuccess = [self selectNFCAppWith:OKLiteCommandExportMnemonic];;
  BOOL openSecureChannelSuccess2 = [self openSecureChannel];
  if (!selectNFCAppSuccess || !openSecureChannelSuccess2) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,nil,status);
    return;
  }

  NSString *mnc = nil;
  OKNFCLitePINVerifyResult verifyResult = [self verifyPin:pin];
  if (verifyResult == OKNFCLitePINVerifyResultPass) {
    mnc = [self getMnc];
    if (mnc) {
      status = OKNFCLiteGetMncStatusSuccess;
    }
  } else if (verifyResult == OKNFCLitePINVerifyResultNotMatch) {
    status = OKNFCLiteGetMncStatusPinNotMatch;
  } else if (verifyResult == OKNFCLitePINVerifyResultLocked) {
    status = OKNFCLiteGetMncStatusLocked;
  }
  [self.delegate endNFCSessionWithError:status != OKNFCLiteGetMncStatusSuccess];
  callback(self,mnc,status);
}

#pragma mark - changePin

- (void)changePin:(NSString *)oldPin to:(NSString *)newPin complete:(ChangePinCallback)callback {
  if (![self syncLiteInfo]) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,OKNFCLiteChangePinStatusError);
    return;
  }

  if (self.status == OKNFCLiteStatusNewCard) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,OKNFCLiteChangePinStatusError);
    return;
  }

  if (![self openSecureChannel]) {
    [self.delegate endNFCSessionWithError:YES];
    callback(self,OKNFCLiteChangePinStatusError);
    return;
  };

  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandChangePIN version:self.version];
  OKNFCLitePINVerifyResult result = [self performPINCommand:modal apdu:[modal changePIN:oldPin newPin:newPin]];
  OKNFCLiteChangePinStatus status = OKNFCLiteChangePinStatusError;
  switch (result) {
    case OKNFCLitePINVerifyResultPass: status = OKNFCLiteChangePinStatusSuccess; break;
    case OKNFCLitePINVerifyResultNotMatch: status = OKNFCLiteChangePinStatusPinNotMatch; break;
    case OKNFCLitePINVerifyResultLocked: status = OKNFCLiteChangePinStatusLocked; break;
    case OKNFCLitePINVerifyResultError: break;
  }
  [self.delegate endNFCSessionWithError:status != OKNFCLiteChangePinStatusSuccess];
  callback(self, status);
}


#pragma mark - OKNFCLiteAppBackup / OKNFCLiteAppSecure

-(OKNFCLiteApp)getLiteAppWithCommand:(OKLiteCommand)command {
  switch (command) {
    case OKLiteCommandGetCardSN:
    case OKLiteCommandGetPINStatus:
    case OKLiteCommandPinRTL:
    case OKLiteCommandSetPIN:
    case OKLiteCommandChangePIN:
    case OKLiteCommandWipeCard:
      return self.version == OKNFCLiteVersionV1 ? OKNFCLiteAppSecure : OKNFCLiteAppBackup;
    case OKLiteCommandGetBackupStatus:
    case OKLiteCommandVerifyPIN:
    case OKLiteCommandImportMnemonic:
    case OKLiteCommandExportMnemonic:
      return OKNFCLiteAppBackup;
    default:
      break;
  }
  return OKNFCLiteAppNONE;
}

- (BOOL)selectNFCAppWith:(OKLiteCommand)command {
  OKNFCLiteApp app = [self getLiteAppWithCommand:command];

  if(app != OKNFCLiteAppNONE) {
    __block BOOL selectSuccess = NO;
    dispatch_semaphore_t sema = dispatch_semaphore_create(0);
    OKLiteCommand command = OKLiteCommandSelectSecure;
    if (app == OKNFCLiteAppBackup) {
      command = OKLiteCommandSelectBackup;
    }
    OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:command version:self.version];
    [self.commandTool sendCommandWithAPDU:[modal buildAPDU]
                                    modal:modal
                        completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
      selectSuccess = sw1 == OKNFC_SW1_OK;
      dispatch_semaphore_signal(sema);
    }];
    dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
    if (selectSuccess) {
      self.selectNFCApp = app;
    } else {
      self.selectNFCApp = OKNFCLiteAppNONE;
    }
    return selectSuccess;
  }
  return true;

}

- (BOOL)openSecureChannel {
  __block BOOL success = NO;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal1 = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandOpenChannel_1 version:self.version];
  [self.commandTool sendCommandWithAPDU:[modal1 buildAPDU]
                                  modal:modal1
                      completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    OKLiteCommandModal *modal2 = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandOpenChannel_2 version:self.version];
    [self.commandTool sendCommandWithAPDU:[modal2 buildAPDU]
                                    modal:modal2
                        completionHandler:^(NSData * _Nonnull responseData_2, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
      success = [OKNFCBridge openChannel:responseData_2];
      dispatch_semaphore_signal(sema);
    }];
  }];
  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return success;
}

#pragma mark - Commands

- (NSString *)getSN {
  __block NSString *SN = nil;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandGetCardSN version:self.version];
  [self.commandTool sendCommandWithAPDU:[modal buildAPDU] modal:modal completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString *parseRespon) {
    if (sw1 != OKNFC_SW1_OK) {
      dispatch_semaphore_signal(sema);
      return;
    }
    SN = [[NSString alloc] initWithData:responseData encoding:NSUTF8StringEncoding];
    dispatch_semaphore_signal(sema);
  }];
  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return SN;
}

- (OKNFCLitePINVerifyResult)verifyPin:(NSString *)pin {
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandVerifyPIN version:self.version];
  return [self performPINCommand:modal apdu:[modal verifyPIN:pin]];
}

- (OKNFCLitePINVerifyResult)performPINCommand:(OKLiteCommandModal *)modal apdu:(NFCISO7816APDU *)apdu {
  if (!apdu) return OKNFCLitePINVerifyResultError;
  __block OKNFCLitePINVerifyResult result = OKNFCLitePINVerifyResultError;
  __block NSUInteger attempts = 0;
  __block BOOL legacyChangeFailure = NO;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  modal.parseResp = YES;
  [self.commandTool sendCommandWithAPDU:apdu modal:modal
                      completionHandler:^(NSData *data, uint8_t sw1, uint8_t sw2, NSError *error, NSString *parsed) {
    // Only a protected success can authorize the next operation. Failure
    // status words are hints for the UI and cannot authorize a wipe.
    if (!error) {
      if (sw1 == OKNFC_SW1_OK && sw2 == 0 && parsed != nil) {
        result = OKNFCLitePINVerifyResultPass;
        attempts = 10;
      } else if (sw1 == 0x9b && sw2 == 0x01 && self.version == OKNFCLiteVersionV1 &&
                 modal.command == OKLiteCommandChangePIN) {
        legacyChangeFailure = YES;
      } else if ((sw1 == 0x69 && sw2 == 0x83) || (sw1 == 0x63 && sw2 == 0xc0)) {
        result = OKNFCLitePINVerifyResultLocked;
      } else if (sw1 == 0x63 && sw2 >= 0xc1 && sw2 <= 0xca) {
        attempts = sw2 & 0x0f;
        result = OKNFCLitePINVerifyResultNotMatch;
      }
    }
    dispatch_semaphore_signal(sema);
  }];
  if (dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC))) {
    return OKNFCLitePINVerifyResultError;
  }
  if (legacyChangeFailure) {
    // V1 reports the remaining attempts separately. This read can only classify failure.
    OKLiteCommandModal *retry = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandPinRTL version:self.version];
    [self.commandTool sendCommandWithAPDU:[retry buildAPDU] modal:retry
                        completionHandler:^(NSData *data, uint8_t sw1, uint8_t sw2, NSError *error, NSString *parsed) {
      if (!error && sw1 == OKNFC_SW1_OK && sw2 == 0 && data.length == 1) {
        attempts = ((const uint8_t *)data.bytes)[0];
        if (attempts <= 10) result = attempts ? OKNFCLitePINVerifyResultNotMatch : OKNFCLitePINVerifyResultLocked;
      }
      dispatch_semaphore_signal(sema);
    }];
    if (dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC))) {
      return OKNFCLitePINVerifyResultError;
    }
  }
  if (result != OKNFCLitePINVerifyResultError) self.pinRTL = attempts;
  return result;
}

- (BOOL)verifyCert {
  if (self.certVerified) {
    return true;
  }

  if (!self.SN.length) {
    NSString *liteSN = [self getSN]
    ;
    self.SN = liteSN;
  }

  __block BOOL isVerificationPass = NO;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandGetCardCert version:self.version];
  [self.commandTool sendCommandWithAPDU:[modal buildAPDU]
                                  modal:modal
                      completionHandler:^(NSData * _Nonnull certData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    isVerificationPass = YES;

    if (sw1 != OKNFC_SW1_OK) {
      [LCLogger error:@"获取证书失败"];
      isVerificationPass = NO;
      dispatch_semaphore_signal(sema);
      return;
    }

    if (![OKNFCBridge verifySN:self.SN withCert:certData]) {
      [LCLogger error:@"验证证书失败"];
      isVerificationPass = NO;
    }

    if (![OKNFCBridge JUB_GPC_Initialize:certData]) {
      [LCLogger error:@"初始化安全通道失败"];
      isVerificationPass = NO;
    }

    dispatch_semaphore_signal(sema);
  }];

  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  self.certVerified = isVerificationPass;

  return isVerificationPass;
}

- (NSNumber *)readBackupStatus {
  if (self.version != OKNFCLiteVersionV2) return nil;
  __block NSNumber *flag = nil;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandGetBackupStatus version:self.version];
  [self.commandTool sendCommandWithAPDU:[modal buildAPDU] modal:modal
                     completionHandler:^(NSData *data, uint8_t sw1, uint8_t sw2, NSError *error, NSString *parsed) {
    if (!error && sw1 == OKNFC_SW1_OK && sw2 == 0 && data.length == 1) {
      uint8_t value = ((const uint8_t *)data.bytes)[0];
      if (value == 0 || value == 2) flag = @((BOOL)(value == 2));
    }
    dispatch_semaphore_signal(sema);
  }];
  if (dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC))) return nil;
  return flag;
}

// 获取 PIN 状态，-1: 无pin，0~10: 剩余次数
- (NSInteger)getPINStatus {

  __block NSInteger pinStatus = OKNFC_PIN_ERROR;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);

  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandGetPINStatus version:self.version];
  [self.commandTool sendCommandWithAPDU:[modal buildAPDU]
                                  modal:modal
                      completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    if (error != nil || sw1 != OKNFC_SW1_OK || responseData.length == 0) {
      [LCLogger error:@"获取 PIN 状态失败"];
      dispatch_semaphore_signal(sema);
      return;
    }
    if (self.version == OKNFCLiteVersionV2 &&
        (sw2 != 0 || responseData.length != 1 || ((const uint8_t *)responseData.bytes)[0] > 2)) {
      dispatch_semaphore_signal(sema);
      return;
    }
    if (responseData.toHexString.intValue == 2) {
      [LCLogger debug:@"未设置 PIN"];
      pinStatus = OKNFC_PIN_UNSET;
      dispatch_semaphore_signal(sema);
      return;
    } else {
      OKLiteCommandModal *modal2 = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandPinRTL version:self.version];
      [self.commandTool sendCommandWithAPDU:[modal2 buildAPDU] modal:modal2 completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
        if (error == nil && sw1 == OKNFC_SW1_OK && responseData.length > 0) {
          unsigned int outVal = 0;
          NSScanner* scanner = [NSScanner scannerWithString:responseData.toHexString];
          if ([scanner scanHexInt:&outVal]) {
            pinStatus = outVal;
          }
        }
        dispatch_semaphore_signal(sema);
      }];
    }
  }];

  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return pinStatus;
}

- (BOOL)setMnc:(NSString *)mnc {
  __block BOOL success = NO;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandImportMnemonic version:self.version];
  modal.parseResp = self.version == OKNFCLiteVersionV2;
  [self.commandTool sendCommandWithAPDU:[modal importMnemonic:mnc] modal:modal completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    if (sw1 != OKNFC_SW1_OK || (self.version == OKNFCLiteVersionV2 && (error || sw2 != 0))) {
      dispatch_semaphore_signal(sema);
      return;
    }
    success = YES;
    dispatch_semaphore_signal(sema);
  }];

  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return success;
}

- (NSString *)getMnc {
  __weak typeof(self) weakSelf = self;
  __block NSString *mnc = nil;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandExportMnemonic version:self.version];
  modal.parseResp = self.version == OKNFCLiteVersionV2;
  [self.commandTool sendCommandWithAPDU:[modal buildAPDU] modal:modal completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    if (sw1 != OKNFC_SW1_OK) {
      dispatch_semaphore_signal(sema);
      return;
    }
    if (weakSelf.version == OKNFCLiteVersionV1) {
      /// https://onekeyhq.atlassian.net/wiki/spaces/ONEKEY/pages/10551684/Lite
      mnc = responseData.toHexString;
    } else {
      mnc = parseRespon;
    }
    dispatch_semaphore_signal(sema);
  }];

  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return mnc;
}

- (BOOL)setPin:(NSString *)pin {

  __block BOOL success = NO;
  dispatch_semaphore_t sema = dispatch_semaphore_create(0);
  OKLiteCommandModal *modal = [[OKLiteCommandModal alloc] initWithCommand:OKLiteCommandSetPIN version:self.version];
  modal.parseResp = self.version == OKNFCLiteVersionV2;

  [self.commandTool sendCommandWithAPDU:[modal setPIN:pin] modal:modal completionHandler:^(NSData * _Nonnull responseData, uint8_t sw1, uint8_t sw2, NSError * _Nullable error, NSString * _Nonnull parseRespon) {
    if (sw1 != OKNFC_SW1_OK || (self.version == OKNFCLiteVersionV2 && (error || sw2 != 0))) {
      dispatch_semaphore_signal(sema);
      return;
    }
    success = YES;
    [LCLogger debug:@"成功设置 PIN"];
    dispatch_semaphore_signal(sema);
  }];

  dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC));
  return success;
}

@end
