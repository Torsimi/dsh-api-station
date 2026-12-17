/**
 * Sub2API gateway bound to one site. All product-specific HTTP lives in ./api.js.
 * @module dsh-api/gateways/sub2api
 */
import { Sub2Api } from "./api.js";

export class Sub2Gateway {
  /** @param {{apiBase: () => string, timeoutMs: () => number, fetchImpl?: any, logger?: any}} deps */
  constructor(deps) {
    this.deps = deps;
    this.api = new Sub2Api(deps);
  }

  siteStatus(signal) { return this.api.siteStatus(signal); }
  pricing(signal) { return this.api.pricing(signal); }
  login(email, password, signal) { return this.api.login(email, password, signal); }
  forgotPassword(email, signal) { return this.api.forgotPassword(email, signal); }
  resetPassword(input, signal) { return this.api.resetPassword(input, signal); }
  refresh(session, signal) { return this.api.refresh(session, signal); }
  logout(session) { return this.api.logout(session); }
  profile(session, signal) { return this.api.profile(session, signal); }
  groups(session, signal) { return this.api.groups(session, signal); }
  userModels(session, signal) { return this.api.userModels(session, signal); }
  listKeys(session, signal) { return this.api.listKeys(session, signal); }
  revealKey(session, id, signal) { return this.api.revealKey(session, id, signal); }
  createKey(session, options, signal) { return this.api.createKey(session, options, signal); }
  updateKeyGroup(session, id, groupId, signal) { return this.api.updateKeyGroup(session, id, groupId, signal); }
  deleteKey(session, id, signal) { return this.api.deleteKey(session, id, signal); }
  topupInfo(session, signal) { return this.api.topupInfo(session, signal); }
  redeem(session, code, signal) { return this.api.redeem(session, code, signal); }
  logs(session, options, signal) { return this.api.logs(session, options, signal); }
  quotaDates(session, options, signal) { return this.api.quotaDates(session, options, signal); }
  affCode(session, signal) { return this.api.affCode(session, signal); }
  gatewayModels(apiKey, signal, baseUrl) { return this.api.gatewayModels(apiKey, signal, baseUrl); }
}
