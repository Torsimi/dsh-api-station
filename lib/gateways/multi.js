import { GatewayError, requestJson, unwrap } from "../util.js";
import { NewApiGateway } from "./newapi/index.js";
const fail = (message,code="unsupported_protocol")=>new GatewayError(message,{code,status:400});
export async function protocolFor(base, requested, fetchImpl) {
  if (["newapi","sub2api","openai"].includes(requested)) return requested;
  if (requested !== "auto") throw fail("请选择支持的协议。");
  // Only public metadata is read. A timeout or an ambiguous reply is not a protocol match.
  const deadline=AbortSignal.timeout(10500);
  const controller=new AbortController();
  const signal=AbortSignal.any([deadline,controller.signal]);
  let blocked=false, slow=false, offline=false;
  const probe=async(path,kind,match)=>{
    try {
      const response=await (fetchImpl??fetch)(base+path,{method:"GET",redirect:"error",credentials:"omit",signal,headers:{Accept:"application/json"}});
      if(response.status===403 || response.status===429) blocked=true;
      if(!response.ok) return null;
      const json=await response.json().catch(()=>null);
      if(!json?.data || typeof json.data!=="object" || Array.isArray(json.data))return null;
      return match(json,json.data)?kind:null;
    } catch { if(deadline.aborted)slow=true;else offline=true;return null; }
  };
  const candidates=[
    probe("/api/status","newapi",(j,d)=>j.success===true && (Number(d.quota_per_unit)>0 || (typeof d.system_name==="string" && ("version" in d || "password_login" in d || "turnstile_check" in d)))),
    probe("/api/v1/settings/public","sub2api",(j,d)=>[0,"0"].includes(j.code) && (typeof d.registration_enabled==="boolean" || (typeof d.site_name==="string" && d.site_name.trim()!==""))),
  ];
  try {
    const matches=(await Promise.all(candidates)).filter(Boolean);
    if(matches.length===1)return matches[0];
    if(matches.length>1)throw fail("同时识别到两种协议，请手动选择。","ambiguous_protocol");
    if(blocked)throw fail("站点限制了自动识别，请稍后重试或手动选协议。","protocol_blocked");
    if(slow || deadline.aborted)throw fail("自动识别超时，未提交密码。可手动选择协议。","protocol_timeout");
    if(offline)throw fail("无法连接站点，请核对网址和网络。","protocol_network");
    throw fail("未识别到管理协议。请手动选择，或用 OpenAI 兼容模式导入密钥。","unknown_protocol");
  } finally {controller.abort()} 
}

export function loginHint(error) {
  const status=Number(error?.status);
  const text=String(error?.code||"")+" "+String(error?.message||"");
  if(status===429 || /rate.limit|too many|限流|频繁|SESSION_LIMIT/i.test(text))return "登录次数或会话数受限，请稍后再试。";
  if(/captcha|turnstile|人机|验证码|二次验证|2fa|two.factor|mfa|login_incomplete|额外验证/i.test(text))return "站点需要额外验证，请前往官网完成验证或导入 API 密钥。";
  if(/login_config_timeout/i.test(text))return "读取登录配置超时，尚未提交密码。";
  if(/timeout|network|aborted|超时|连接中断/i.test(text))return "连接站点超时或中断，请检查网络并刷新登录状态。";
  if(status===404 || status===405 || /invalid_json|not_json/i.test(text))return "登录接口不匹配，请核对站点根地址及网关协议。";
  if(status>=500)return "站点服务暂时不可用，请稍后重试。";
  if(/密码不正确|密码不对|密码错误|invalid.credentials|incorrect.password|wrong.password|invalid.password|账号或密码|邮箱或密码/i.test(text))return "账号或密码不正确，或账号受限。请核对登录方式和大小写。";
  if(status===403)return "站点拒绝登录，请在官网检查账号权限或验证要求。";
  if(status===401 || /login_rejected/i.test(text))return "登录未通过，请核对账号、密码和登录方式。";
  if(/insecure_transport|HTTPS/i.test(text))return "请使用 HTTPS 站点地址。";
  return "登录未完成，请核对站点协议；若需网页授权，请改用导入密钥。";
}

export function buildGateway(kind,deps) {
  if(!kind || kind==="newapi")return new NewApiGateway(deps);
  const unsupported=async()=>{throw fail("该操作请在站点控制台完成。")};
  const send=async(path,body,access,signal)=>{
    const base=deps.apiBase().replace(/\/+$/,"");
    const {payload}=await requestJson(base+path,{body,method:body?"POST":"GET",headers:access?{Authorization:`Bearer ${access}`}:{},timeoutMs:deps.timeoutMs(),signal,fetchImpl:(url,init)=>(deps.fetchImpl??fetch)(url,{...init,redirect:"error"})});
    if(path==="/api/v1/auth/login" && payload?.code && payload.code!==200)throw fail(loginHint({message:payload.message,code:payload.code}),"login_rejected");
    if(payload?.code!==undefined && payload.code!==0 && payload.code!==200)throw fail("站点未接受请求，请检查登录方式或到官网完成验证。","site_rejected");
    return unwrap(payload);
  };
  const gateway={
    siteStatus:async()=>({quota_per_unit:1000000,quota_display_type:"USD"}),
    gatewayModels:(key,signal)=>send("/v1/models",undefined,key,signal),
    pricing:async()=>[],groups:async()=>({}),listKeys:async()=>[],logout:async()=>{},
    login:unsupported,refresh:unsupported,profile:unsupported,logs:unsupported,quotaDates:unsupported,createKey:unsupported,deleteKey:unsupported,updateKeyGroup:unsupported,redeem:unsupported,topupInfo:unsupported,affCode:unsupported,forgotPassword:unsupported,resetPassword:unsupported,
  };
  if(kind==="openai")return gateway;
  if(kind!=="sub2api")throw fail("不支持的网关类型");
  gateway.login=async(email,password,signal)=>{
    const url=new URL(deps.apiBase());
    if(url.protocol!=="https:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))throw fail("登录需要 HTTPS");
    if (!/^[^@\s]+@[^@\s]+$/.test(email))throw fail("Sub2API 请使用注册邮箱登录。","email_required");
    const data=await send("/api/v1/auth/login",{email,password},null,signal);
    if(!data?.access_token || !data.user?.id)throw fail("未取得登录会话。需要额外验证时请使用官网生成的 API 密钥。","login_incomplete");
    return {accessToken:data.access_token,accessExpiresAt:Date.now()+1000*(Number(data.expires_in)||3600),username:data.user.username||email,email:data.user.email||email,userId:Number(data.user.id),user:{id:data.user.id,username:data.user.username,email:data.user.email}};
  };
  gateway.profile=async(session,signal)=>{const data=await send("/api/v1/auth/me",undefined,session.accessToken,signal);const user=data?.user??data;return {quota:user?.balance!=null && Number.isFinite(Number(user.balance))?Math.round(Number(user.balance)*1e6):null}};
  return gateway;
}
