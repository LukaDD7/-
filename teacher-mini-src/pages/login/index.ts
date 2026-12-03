import {call,session,wechatCode} from '../../api';
Page({data:{inviteCode:'',linkTicket:'',accepted:false,busy:false,error:''},
 field(e:any){this.setData({[e.currentTarget.dataset.field]:e.detail.value});},
 accepted(e:any){this.setData({accepted:e.detail.value.length>0});},
 privacy(){wx.showModal({title:'AI 通知整理隐私说明',content:'微信登录仅用于识别账号和控制 AI 使用额度，不索取手机号或头像。教师工作、学生和事件资料仍只保存在本机；只有主动点击 AI 整理时，所选通知文字或图片和日期基准才发送至服务端及所配置的模型服务。请先遮挡无关学生信息，也可使用不发送通知的本机规则整理。',showCancel:false});},
 async login(){if(!this.data.accepted){this.setData({error:'请先阅读并同意 AI 通知整理隐私说明'});return;}this.setData({busy:true,error:''});try{const result=await call('/api/auth/wechat','POST',{code:await wechatCode(),...(this.data.inviteCode.trim()?{inviteCode:this.data.inviteCode.trim().toUpperCase()}:{}),...(this.data.linkTicket.trim()?{linkTicket:this.data.linkTicket.trim()}: {})},false);session.set(result.token);wx.navigateBack();}catch(e){this.setData({error:e instanceof Error?e.message:'登录失败'});}finally{this.setData({busy:false});}}
});
