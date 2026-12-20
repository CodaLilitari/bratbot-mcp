// SPDX-License-Identifier: GPL-3.0-only
// Modified in December 2026 for ecovacs-deebot 1.0.0-alpha.24 from RonnyWinkler's owner
// verification flow in https://github.com/mrbungle64/ecovacs-deebot.js/pull/609
// reviewed at 888ea5b0f16cf0aedbcc2d38d06b865905e7bd54. The SDK handles
// account session creation, validation, encryption and HTTPS.
const login='user/login2';
const verify='user/loginByRiskVerify';

export function ownerLogin(Sdk){
  return class OwnerLogin extends Sdk {
    #challenge;
    #emailRequest;
    getPortalPath(path){
      const base=super.getPortalPath(path);
      return path===login || path===verify ? base.replace('/v1/private/','/v2/private/') : base;
    }
    getVerificationMetaObject(){
      return {...super.getVerificationMetaObject(),appVersion:'3.16.1'};
    }
    async connect(account,password){
      if(!account || !password || !this.country || this.country==='CN')throw new Error('Unsupported account');
      this.account=account;
      this.#challenge=this.#emailRequest=null;
      const key=await this.getVerificationPublicKey();
      const result=await this.callVerificationApi(login,{
        encryptAccount:Sdk.encryptWithPublicKey(account,key),
        encryptPwd:Sdk.encryptWithPublicKey(password,key)
      });
      if(result?.loginResult==='HIGH_RISK'){
        if(!result.riskTicket)throw new Error('Missing verification challenge');
        this.#challenge=result.riskTicket;
        throw new Sdk.DeviceVerificationRequired();
      }
      return this.#finish(result);
    }
    async requestDeviceVerificationCode(){
      if(!this.#challenge || this.#emailRequest)throw new Error('No pending challenge');
      const email=await this.callVerificationApi('user/sendEmailVerifyCode',{
        encryptEmail:await this.encryptAccount(this.account),
        verifyType:'EMAIL_LOGIN_RISK_CHECK',supportChar:'N',isForce:'N'
      });
      if(!email?.verifyId)throw new Error('Missing email confirmation');
      this.#emailRequest=email.verifyId;
    }
    async verifyDevice(input){
      const verifyCode=input.trim();
      if(!this.#challenge || !this.#emailRequest || !verifyCode)throw new Error('Incomplete verification');
      try {
        const result=await this.callVerificationApi(verify,{
          encryptEmail:await this.encryptAccount(this.account),verifyCode,
          riskTicket:this.#challenge,verifyId:this.#emailRequest
        });
        return this.#finish(result);
      } finally {
        this.#challenge=this.#emailRequest=null;
      }
    }
    #finish(result){
      if(!result?.uid || !result.accessToken)throw new Error('Incomplete login response');
      return this.loginWithAccountToken(result.uid,result.accessToken);
    }
  };
}
