//
//  OKLiteV2.m
//  OneKeyWallet
//
//  Created by linleiqin on 2023/6/27.
//

#import "OKLiteV2.h"
#import "OKLiteCommandTool.h"
#import "OKNFCUtility.h"

@interface OKLiteV2 ()

@end

@implementation OKLiteV2

- (instancetype)initWithDelegate:(id<OKNFCManagerDelegate>)delegate {
    self = [super initWithDelegate:delegate];
    if (!self) return self;
    self.version = OKNFCLiteVersionV2;
    return self;
}

#pragma mark - setMnemonic

- (void)setMnemonic:(NSString *)mnemonic
            withPin:(NSString *)pin
          overwrite:(BOOL)overwrite
           complete:(SetMnemonicCallback)callBack {
    // The manager has already checked the expected serial for guarded writes.
    NSString *checkedSerial = self.SN;
    if (![self syncLiteInfo]) {
        [self.delegate endNFCSessionWithError:YES];
        callBack(nil, OKNFCLiteSetMncStatusError);
        return;
    }
    if (checkedSerial && ![checkedSerial isEqualToString:self.SN]) {
        [self.delegate endNFCSessionWithError:YES];
        callBack(self, OKNFCLiteSetMncStatusSNNotMatch);
        return;
    }

    self.hasBackup = [self readBackupStatus];
    BOOL fresh = self.status == OKNFCLiteStatusNewCard;
    if (!self.hasBackup || (fresh && self.hasBackup.boolValue) ||
        (!fresh && self.status != OKNFCLiteStatusActivated)) {
        [self.delegate endNFCSessionWithError:YES];
        callBack(nil, OKNFCLiteSetMncStatusError);
        return;
    }
    if (self.hasBackup.boolValue || overwrite == fresh) {
        [self.delegate endNFCSessionWithError:YES];
        // Only an occupied card maps to AlreadyInitialized in the bridge.
        callBack(self.hasBackup.boolValue ? self : nil, OKNFCLiteSetMncStatusError);
        return;
    }

    // Setting a V2 PIN also erases the backup. Resume with the existing PIN.
    if (![self selectNFCAppWith:OKLiteCommandImportMnemonic] ||
        ![self openSecureChannel] || (fresh && ![self setPin:pin])) {
        [self.delegate endNFCSessionWithError:YES];
        callBack(nil, OKNFCLiteSetMncStatusError);
        return;
    }

    OKNFCLiteSetMncStatus status = OKNFCLiteSetMncStatusError;
    OKNFCLitePINVerifyResult verifyResult = [self verifyPin:pin];
    if (verifyResult == OKNFCLitePINVerifyResultPass) {
        if ([self setMnc:mnemonic]) {
            self.status = OKNFCLiteStatusActivated;
            self.hasBackup = @YES;
            status = OKNFCLiteSetMncStatusSuccess;
        }
    } else if (verifyResult == OKNFCLitePINVerifyResultNotMatch) {
        status = OKNFCLiteSetMncStatusPinNotMatch;
        if (self.pinRTL == 0) {
            status = [self resetSync] ? OKNFCLiteSetMncStatusWiped : OKNFCLiteSetMncStatusError;
            if (status == OKNFCLiteSetMncStatusWiped) self.status = OKNFCLiteStatusNewCard;
        }
    }
    [self.delegate endNFCSessionWithError:status != OKNFCLiteSetMncStatusSuccess];
    callBack(status == OKNFCLiteSetMncStatusError ? nil : self, status);
}

@end
