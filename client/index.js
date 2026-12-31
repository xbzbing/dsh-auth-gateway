window.__ModuleLoader__.load({
	id: "dsh-auth-gateway",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		var __defProp = Object.defineProperty;
		var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
		var __getOwnPropNames = Object.getOwnPropertyNames;
		var __hasOwnProp = Object.prototype.hasOwnProperty;
		var __export = (target, all) => {
		  for (var name in all)
		    __defProp(target, name, { get: all[name], enumerable: true });
		};
		var __copyProps = (to, from, except, desc) => {
		  if (from && typeof from === "object" || typeof from === "function") {
		    for (let key of __getOwnPropNames(from))
		      if (!__hasOwnProp.call(to, key) && key !== except)
		        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
		  }
		  return to;
		};
		var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

		// client/src/index.jsx
		var index_exports = {};
		__export(index_exports, {
		  apply: () => apply,
		  inject: () => inject
		});
		module.exports = __toCommonJS(index_exports);
		var import_react3 = require("react");
		var import_dsh_client_ui_slots = require("@deepseek-ai/dsh-client-ui-slots");

		// client/src/update-notice.js
		function readVersion(data) {
		  return {
		    version: typeof data?.version === "string" ? data.version : "",
		    // Only ever an http(s) URL: the gateway normalizes it (lib/version.js
		    // normalizeRepository), and anything else is dropped rather than rendered
		    // into an href.
		    repository: /^https?:\/\//.test(data?.repository) ? data.repository : "",
		    update: data?.update || {}
		  };
		}
		function failedUpdate(reason) {
		  return { latest: null, updateAvailable: null, checkedAt: null, error: reason };
		}
		function afterCheckAttempt(previous, { data, error } = {}) {
		  if (data?.ok === true) return readVersion(data);
		  return { ...previous || readVersion(null), update: failedUpdate(error ?? "unauthenticated") };
		}
		function updateNotice(update, t, repository) {
		  if (update?.updateAvailable === true) {
		    return {
		      tone: "banner",
		      text: t("about.updateAvailable", { version: update.latest || "" }),
		      href: repository ? repository + "/releases" : ""
		    };
		  }
		  if (update?.updateAvailable === false) {
		    return { tone: "muted", text: t("about.upToDate"), href: "" };
		  }
		  if (typeof update?.error === "string" && update.error !== "") {
		    return { tone: "muted", text: t("about.checkFailed"), href: "" };
		  }
		  return null;
		}

		// client/src/cookie-secure.js
		function cookieSecureState(mode, protocol) {
		  const m = mode === true || mode === false ? mode : "auto";
		  const https = protocol === "https:";
		  if (m === true) return https ? "forced-https" : "forced-http";
		  if (m === false) return "off";
		  return https ? "auto-https" : "auto-http";
		}
		function cookieSecureEffective(state) {
		  return state === "auto-https" || state === "forced-https";
		}

		// client/src/cookie-name.js
		var COOKIE_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
		function isValidCookieName(name) {
		  return typeof name === "string" && name.length > 0 && name.length <= 128 && COOKIE_NAME_PATTERN.test(name) && !/^__(?:host|secure|http)-/i.test(name);
		}
		function cookieNameChangeAction({ reset = false, saving, source, current, deployment, draft }) {
		  if (saving) return { kind: "ignore" };
		  if (reset) {
		    if (source !== "panel") return { kind: "ignore" };
		    if (deployment === current) return { kind: "submit", name: deployment, reset: true };
		    return { kind: "confirm", name: deployment, reset: true };
		  }
		  if (draft === current) return { kind: "ignore" };
		  if (!isValidCookieName(draft)) return { kind: "invalid" };
		  return { kind: "confirm", name: draft, reset: false };
		}

		// client/src/locales.js
		var NS = "dsh-auth-gateway";
		var zh = {
		  "nav": "\u8BA4\u8BC1\u8BBE\u7F6E",
		  "header.desc": "\u7BA1\u7406\u767B\u5F55\u5BC6\u7801\u3001\u53CC\u56E0\u7D20\u8BA4\u8BC1\u4E0E\u767B\u5F55\u4F1A\u8BDD\u3002",
		  "detail.guide.title": "\u7BA1\u7406\u8BA4\u8BC1\u8BBE\u7F6E",
		  "detail.guide.body": "\u5BC6\u7801\u3001\u53CC\u56E0\u7D20\u8BA4\u8BC1\u4E0E Cookie \u5B89\u5168\u7B49\u64CD\u4F5C\u4F4D\u4E8E\u300C\u8BBE\u7F6E\u300D\u83DC\u5355\u7684\u300C\u8BA4\u8BC1\u8BBE\u7F6E\u300D\uFF1A\u70B9\u51FB\u4FA7\u8FB9\u680F\u5E95\u90E8\u7684\u300C\u8BBE\u7F6E\u300D\u6253\u5F00\u83DC\u5355\uFF0C\u518D\u9009\u62E9\u300C\u8BA4\u8BC1\u8BBE\u7F6E\u300D\u3002",
		  "loading": "\u52A0\u8F7D\u4E2D...",
		  "otp.title": "OTP \u53CC\u56E0\u7D20\u8BA4\u8BC1",
		  "otp.enabled": "\u5DF2\u542F\u7528",
		  "otp.disabled": "\u672A\u542F\u7528",
		  "otp.desc": "\u542F\u7528\u540E\u767B\u5F55\u9700\u8981\u5BC6\u7801 + \u9A8C\u8BC1\u7801\uFF1B\u517C\u5BB9 Google Authenticator\u3001Authy \u7B49 TOTP \u5E94\u7528\uFF0C\u5E76\u63D0\u4F9B\u4E00\u6B21\u6027\u5907\u4EFD\u4EE3\u7801\u3002",
		  "otp.enable": "\u542F\u7528 OTP",
		  "otp.disable": "\u7981\u7528 OTP",
		  "otp.disable.confirm": "\u8F93\u5165\u5F53\u524D {digits} \u4F4D\u9A8C\u8BC1\u7801\u6216\u4E00\u4E2A\u672A\u4F7F\u7528\u7684\u5907\u4EFD\u4EE3\u7801\u4EE5\u786E\u8BA4\u7981\u7528\uFF1A",
		  "otp.disable.confirmBtn": "\u786E\u8BA4\u7981\u7528",
		  "otp.disable.progress": "\u7981\u7528\u4E2D...",
		  "otp.codePlaceholder": "\u9A8C\u8BC1\u7801\u6216\u5907\u4EFD\u4EE3\u7801",
		  "password.title": "\u767B\u5F55\u5BC6\u7801",
		  "password.desc": "\u4FEE\u6539\u540E\u6240\u6709\u4F1A\u8BDD\u5C06\u4E0B\u7EBF\uFF0C\u9700\u8981\u91CD\u65B0\u767B\u5F55\u3002",
		  "password.change": "\u4FEE\u6539\u5BC6\u7801",
		  "password.old": "\u5F53\u524D\u5BC6\u7801",
		  "password.new": "\u65B0\u5BC6\u7801\uFF08\u81F3\u5C11 8 \u4F4D\uFF0C\u542B\u5927\u5C0F\u5199\u5B57\u6BCD\u6216\u7279\u6B8A\u5B57\u7B26\uFF09",
		  "password.confirm": "\u786E\u8BA4\u65B0\u5BC6\u7801",
		  "password.submit": "\u786E\u8BA4\u4FEE\u6539",
		  "password.progress": "\u4FEE\u6539\u4E2D...",
		  "session.title": "\u4F1A\u8BDD\u7BA1\u7406",
		  "session.loggedIn": "\u5DF2\u767B\u5F55",
		  "session.desc": "\u4F1A\u8BDD\u6709\u6548\u671F 30 \u5929\uFF1Bdsh \u91CD\u542F\u540E\u9700\u91CD\u65B0\u767B\u5F55\u3002",
		  "session.logout": "\u9000\u51FA\u767B\u5F55",
		  "cookie.title": "Cookie \u5B89\u5168",
		  "cookie.pill.effective": "Secure \u751F\u6548",
		  "cookie.pill.ineffective": "Secure \u672A\u751F\u6548",
		  "cookie.pill.off": "\u5DF2\u5173\u95ED",
		  "cookie.desc": "Secure \u5C5E\u6027\u53EA\u5141\u8BB8\u6D4F\u89C8\u5668\u7ECF\u52A0\u5BC6\u94FE\u8DEF\uFF08HTTPS\uFF09\u53D1\u9001\u4F1A\u8BDD Cookie\uFF1B\u660E\u6587 HTTP \u4E0B\u5F3A\u5236\u5F00\u542F\u4F1A\u4F7F\u767B\u5F55\u7ACB\u5373\u5931\u6548\u3002",
		  "cookie.state.auto-https": "\u81EA\u52A8\u6A21\u5F0F\uFF1A\u5F53\u524D\u8FDE\u63A5\u4E3A HTTPS\uFF0CSecure \u5DF2\u751F\u6548\u3002",
		  "cookie.state.auto-http": "\u81EA\u52A8\u6A21\u5F0F\uFF1A\u5F53\u524D\u4E3A\u660E\u6587 HTTP\uFF0CSecure \u672A\u751F\u6548\uFF1B\u524D\u7F6E TLS\uFF08\u53CD\u5411\u4EE3\u7406\u6216\u8BC1\u4E66\uFF09\u540E\u81EA\u52A8\u542F\u7528\u3002",
		  "cookie.state.forced-https": "\u5DF2\u5F3A\u5236\u5F00\u542F\uFF1A\u5F53\u524D HTTPS \u8FDE\u63A5\u4E0B Secure \u751F\u6548\u3002",
		  "cookie.state.forced-http": "\u5DF2\u5F3A\u5236\u5F00\u542F\uFF1A\u4F46\u5F53\u524D\u4E3A\u660E\u6587 HTTP\uFF0C\u6D4F\u89C8\u5668\u5C06\u62D2\u7EDD\u4FDD\u5B58 Secure Cookie\uFF0C\u767B\u5F55\u4F1A\u7ACB\u5373\u5931\u6548\u2014\u2014\u8BF7\u5148\u542F\u7528 TLS\uFF0C\u6216\u5C06\u914D\u7F6E\u6539\u56DE auto\u3002",
		  "cookie.state.off": "\u5DF2\u663E\u5F0F\u5173\u95ED\uFF1ACookie \u53EF\u7ECF\u660E\u6587\u94FE\u8DEF\u53D1\u9001\uFF08\u4EC5\u5EFA\u8BAE\u5728\u53EF\u4FE1\u5185\u7F51\u4F7F\u7528\uFF1B\u660E\u6587\u4E0B\u4EFB\u4F55\u76D1\u542C\u8005\u90FD\u80FD\u6355\u83B7\u4F1A\u8BDD\uFF09\u3002",
		  "cookie.configHint": "\u7531\u90E8\u7F72\u914D\u7F6E cookieSecure \u63A7\u5236\uFF08auto / true / false\uFF1B\u5F53\u524D\uFF1A{mode}\uFF09",
		  "cookie.source.panel": "\u6765\u6E90\uFF1A\u9762\u677F\u8BBE\u7F6E\uFF08\u5DF2\u6301\u4E45\u5316\uFF0C\u4F18\u5148\u4E8E\u90E8\u7F72\u914D\u7F6E\uFF1B\u53EF\u201C\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E\u201D\u64A4\u9500\uFF09",
		  "cookie.source.deployment": "\u6765\u6E90\uFF1A\u90E8\u7F72\u914D\u7F6E",
		  "cookie.edit.mode.auto": "\u81EA\u52A8\uFF08\u8DDF\u968F\u8FDE\u63A5\uFF09",
		  "cookie.edit.mode.true": "\u5F3A\u5236\u5F00\u542F",
		  "cookie.edit.mode.false": "\u5173\u95ED",
		  "cookie.edit.save": "\u4FDD\u5B58",
		  "cookie.edit.saving": "\u4FDD\u5B58\u4E2D...",
		  "cookie.edit.saved": "\u5DF2\u4FDD\u5B58\uFF0C\u65B0\u7B56\u7565\u7ACB\u5373\u751F\u6548",
		  "cookie.edit.saved.with-hint": "\u5DF2\u4FDD\u5B58\uFF0C\u65B0\u7B56\u7565\u7ACB\u5373\u751F\u6548 {hint}",
		  "cookie.edit.restored": "\u5DF2\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E\uFF0C\u7B56\u7565\u7531\u90E8\u7F72\u914D\u7F6E\u51B3\u5B9A",
		  "cookie.edit.restored.with-hint": "\u5DF2\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E\uFF0C\u7B56\u7565\u7531\u90E8\u7F72\u914D\u7F6E\u51B3\u5B9A {hint}",
		  "cookie.edit.reset": "\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E",
		  "cookie.edit.failed.invalid-mode": "\u65E0\u6548\u7684\u6A21\u5F0F\u503C",
		  "cookie.edit.failed.force-secure-requires-tls": "\u5F53\u524D\u5165\u53E3\u975E TLS\uFF0C\u670D\u52A1\u7AEF\u62D2\u7EDD\u5F3A\u5236\u5F00\u542F Secure",
		  "cookie.edit.failed.storage-unavailable": "\u5F53\u524D\u90E8\u7F72\u4E0D\u652F\u6301\u9762\u677F\u4FEE\u6539\uFF08\u51ED\u636E\u8BB0\u5F55\u670D\u52A1\u4E0D\u53EF\u7528\uFF09",
		  "cookie.edit.failed.storage-failed": "\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
		  "cookie.edit.failed.network": "\u7F51\u7EDC\u9519\u8BEF\uFF0C\u672A\u4FDD\u5B58",
		  "cookie.save.warn.force-on-http": "\u5F53\u524D\u5165\u53E3\u975E TLS\uFF1A\u5F3A\u5236\u5F00\u542F\u540E\uFF0C\u7ECF\u6B64\u660E\u6587\u5165\u53E3\u767B\u5F55\u5C06\u7ACB\u5373\u5931\u6548\uFF08\u6D4F\u89C8\u5668\u62D2\u7EDD\u4FDD\u5B58 Secure Cookie\uFF09\u3002\u8BF7\u6539\u7528 HTTPS \u5165\u53E3\u8BBE\u7F6E\uFF0C\u6216\u5148\u4E3A\u7F51\u5173\u524D\u7F6E TLS\uFF08\u53CD\u5411\u4EE3\u7406\u9700\u900F\u4F20 X-Forwarded-Proto: https\uFF09\u3002",
		  "cookie.save.note.secure-leftover": "\u63D0\u793A\uFF1A\u82E5\u6D4F\u89C8\u5668\u6B64\u524D\u7ECF HTTPS \u8BBF\u95EE\u8FC7\u672C\u7F51\u5173\uFF0C\u4ECD\u4FDD\u7559\u7740\u5E26 Secure \u7684\u65E7\u4F1A\u8BDD Cookie\u2014\u2014\u672C\u660E\u6587\u5165\u53E3\u65E0\u6CD5\u8986\u76D6\u5B83\u3002\u8BF7\u6539\u7528 HTTPS \u5165\u53E3\u91CD\u65B0\u6267\u884C\u6B64\u64CD\u4F5C\uFF0C\u6216\u5728\u6D4F\u89C8\u5668\u4E2D\u6E05\u9664\u672C\u7AD9\u70B9 Cookie\u3002",
		  "cookieName.title": "\u4F1A\u8BDD Cookie \u540D\u79F0",
		  "cookieName.desc": "\u540C\u4E00\u4E3B\u673A\u540D\u4E0B\u7684\u591A\u4E2A\u72EC\u7ACB\u7F51\u5173\u5E94\u4F7F\u7528\u4E0D\u540C\u7684\u540D\u79F0\uFF0C\u907F\u514D\u6D4F\u89C8\u5668\u91CC\u5404\u5B9E\u4F8B\u7684\u767B\u5F55\u6001\u4E92\u76F8\u8986\u76D6\u3002\u9ED8\u8BA4\u540D\u79F0\u4E3A dsh_auth\u3002",
		  "cookieName.label": "Cookie \u540D\u79F0",
		  "cookieName.current": "\u5F53\u524D\u540D\u79F0\uFF1A{name}",
		  "cookieName.rules": "1\u2013128 \u4E2A RFC 6265 token \u5B57\u7B26\uFF0C\u533A\u5206\u5927\u5C0F\u5199\uFF1B\u4E0D\u80FD\u4EE5 __Host-\u3001__Secure- \u6216 __Http- \u5F00\u5934\u3002",
		  "cookieName.source.panelShort": "\u9762\u677F\u8BBE\u7F6E",
		  "cookieName.source.deploymentShort": "\u90E8\u7F72\u914D\u7F6E",
		  "cookieName.source.panel": "\u6765\u6E90\uFF1A\u9762\u677F\u8BBE\u7F6E\uFF08\u5DF2\u6301\u4E45\u5316\uFF0C\u4F18\u5148\u4E8E\u90E8\u7F72\u914D\u7F6E\uFF09",
		  "cookieName.source.deployment": "\u6765\u6E90\uFF1A\u90E8\u7F72\u914D\u7F6E\uFF08cookieName: {name}\uFF09",
		  "cookieName.save": "\u66F4\u6539\u540D\u79F0",
		  "cookieName.saving": "\u66F4\u6539\u4E2D...",
		  "cookieName.reset": "\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E",
		  "cookieName.restored": "\u5DF2\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E",
		  "cookieName.saved": "\u5DF2\u4FDD\u5B58\uFF08\u540D\u79F0\u672A\u53D8\u5316\uFF0C\u65E0\u9700\u91CD\u65B0\u767B\u5F55\uFF09",
		  "cookieName.status.relogin": "\u4F1A\u8BDD Cookie \u540D\u79F0\u5DF2\u66F4\u6539\uFF0C\u6240\u6709\u8BBE\u5907\u5DF2\u9000\u51FA\u767B\u5F55\uFF0C\u6B63\u5728\u524D\u5F80\u767B\u5F55\u9875\u2026",
		  "cookieName.failed.invalid-cookie-name": "\u540D\u79F0\u65E0\u6548\uFF1A\u8BF7\u4F7F\u7528 1\u2013128 \u4E2A RFC 6265 token \u5B57\u7B26\uFF0C\u4E14\u4E0D\u8981\u4F7F\u7528 __Host-\u3001__Secure-\u3001__Http- \u524D\u7F00\u3002",
		  "cookieName.failed.change-in-progress": "\u53E6\u4E00\u4E2A\u540D\u79F0\u53D8\u66F4\u6B63\u5728\u8FDB\u884C\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002",
		  "cookieName.failed.rate-limited": "\u64CD\u4F5C\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5",
		  "cookieName.failed.storage-unavailable": "\u5F53\u524D\u90E8\u7F72\u4E0D\u652F\u6301\u9762\u677F\u4FEE\u6539\uFF08\u51ED\u636E\u8BB0\u5F55\u670D\u52A1\u4E0D\u53EF\u7528\uFF09",
		  "cookieName.failed.storage-failed": "\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
		  "cookieName.failed.network": "\u7F51\u7EDC\u9519\u8BEF\uFF0C\u672A\u4FDD\u5B58",
		  "cookieName.failed.unauthenticated": "\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
		  "cookieName.failed.otp-required": "\u8BF7\u5148\u5B8C\u6210 OTP \u9A8C\u8BC1",
		  "cookieName.failed.onboarding-required": "\u8BF7\u5148\u5B8C\u6210\u5F15\u5BFC\u6D41\u7A0B",
		  "cookieName.failed.session-revoke-failed": "\u540D\u79F0\u5DF2\u66F4\u6539\uFF0C\u4F46\u4F1A\u8BDD\u540A\u9500\u672A\u80FD\u6301\u4E45\u5316\uFF1A\u65E7\u7968\u636E\u53EF\u80FD\u4ECD\u5728\u78C1\u76D8\u4E0A\u3002\u8BF7\u91CD\u65B0\u767B\u5F55\uFF1B\u82E5\u95EE\u9898\u6301\u7EED\uFF0C\u8BF7\u5220\u9664 $DSH_HOME/auth-gateway/sessions.json \u540E\u91CD\u8BD5\u3002",
		  "cookieName.failed.epoch-unavailable": "Cookie \u540D\u79F0\u4EE3\u9645\u8BB0\u5F55\u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u5B89\u5168\u6539\u540D\u3002\u8BF7\u4FEE\u590D\u6216\u5220\u9664 dsh-auth-gateway/cookie-name \u51ED\u636E\u8BB0\u5F55\uFF0C\u5E76\u5220\u9664 $DSH_HOME/auth-gateway/sessions.json \u540E\u91CD\u542F\u7F51\u5173\u3002",
		  "cookieName.dialog.title": "\u66F4\u6539\u4F1A\u8BDD Cookie \u540D\u79F0",
		  "cookieName.dialog.resetTitle": "\u6062\u590D\u90E8\u7F72\u914D\u7F6E\u7684\u4F1A\u8BDD Cookie \u540D\u79F0",
		  "cookieName.dialog.body": "\u5C06\u4F1A\u8BDD Cookie \u540D\u79F0\u4ECE {from} \u6539\u4E3A {to}\u3002",
		  "cookieName.dialog.consequence": "\u66F4\u6539\u540E\uFF0C\u6240\u6709\u5DF2\u767B\u5F55\u6B64\u7F51\u5173\u7684\u8BBE\u5907\uFF08\u5305\u62EC\u5F53\u524D\u8BBE\u5907\uFF09\u90FD\u9700\u8981\u91CD\u65B0\u767B\u5F55\u3002",
		  "cookieName.dialog.confirm": "\u66F4\u6539\u5E76\u91CD\u65B0\u767B\u5F55",
		  "cookieName.dialog.confirmReset": "\u6062\u590D\u5E76\u91CD\u65B0\u767B\u5F55",
		  "cookieName.dialog.saving": "\u6B63\u5728\u66F4\u6539...",
		  "persist.title": "\u4F1A\u8BDD\u6301\u4E45\u5316",
		  "persist.pill.on": "\u5DF2\u5F00\u542F",
		  "persist.pill.off": "\u672A\u5F00\u542F",
		  "persist.desc": "\u5F00\u542F\u540E\u767B\u5F55\u4F1A\u8BDD\u5728 dsh \u91CD\u542F\u540E\u4ECD\u7136\u6709\u6548\uFF0C\u65E0\u9700\u5168\u5458\u91CD\u65B0\u767B\u5F55\uFF08\u63D2\u4EF6\u5347\u7EA7\u3001\u4FEE\u6539\u914D\u7F6E\u3001\u673A\u5668\u91CD\u542F\u90FD\u4E0D\u518D\u8E22\u4EBA\uFF09\u3002\u9ED8\u8BA4\u5173\u95ED\uFF1A\u4F1A\u8BDD\u53EA\u4FDD\u5B58\u5728\u5185\u5B58\u4E2D\u3002",
		  "persist.risk": "\u5F00\u542F\u540E\uFF0C\u6700\u957F 30 \u5929\u7684\u767B\u5F55\u7968\u636E\u4F1A\u4EE5 AES-256-GCM \u5BC6\u6587\u5199\u5165 $DSH_HOME/auth-gateway/sessions.json\u3002\u5BC6\u94A5\u4E0E\u5BC6\u6587\u540C\u76EE\u5F55\uFF0C\u6574\u76EE\u5F55\u6216\u6574\u673A\u5907\u4EFD\u6CC4\u6F0F\u5373\u7B49\u540C\u6CC4\u6F0F\u7968\u636E\uFF1B\u5982\u9700\u771F\u6B63\u9694\u79BB\uFF0C\u8BF7\u7528\u73AF\u5883\u53D8\u91CF DSH_AUTH_GATEWAY_MASTER_KEY \u6CE8\u5165\u4E3B\u5BC6\u94A5\u3002\u4FEE\u6539\u5BC6\u7801\u6216\u542F\u505C OTP \u4F1A\u4F7F\u5168\u90E8\u7968\u636E\u7ACB\u5373\u5931\u6548\u3002",
		  "persist.source.panel": "\u6765\u6E90\uFF1A\u9762\u677F\u8BBE\u7F6E\uFF08\u5DF2\u6301\u4E45\u5316\uFF0C\u4F18\u5148\u4E8E\u90E8\u7F72\u914D\u7F6E\uFF09",
		  "persist.source.deployment": "\u6765\u6E90\uFF1A\u90E8\u7F72\u914D\u7F6E sessionPersistence",
		  "persist.toggle.label": "\u91CD\u542F\u540E\u4FDD\u7559\u767B\u5F55\u72B6\u6001",
		  "persist.toggle.hint": "\u5207\u6362\u4F1A\u5148\u5F39\u51FA\u786E\u8BA4\u6846\uFF0C\u5E76\u9700\u8981\u91CD\u65B0\u8F93\u5165\u5F53\u524D\u5BC6\u7801\u3002",
		  "persist.dialog.onTitle": "\u5F00\u542F\u4F1A\u8BDD\u6301\u4E45\u5316",
		  "persist.dialog.offTitle": "\u5173\u95ED\u4F1A\u8BDD\u6301\u4E45\u5316",
		  "persist.dialog.onBody": "\u5F00\u542F\u540E\uFF0C\u6700\u957F 30 \u5929\u7684\u767B\u5F55\u7968\u636E\u4F1A\u4EE5 AES-256-GCM \u5BC6\u6587\u5199\u5165\u78C1\u76D8\uFF08$DSH_HOME/auth-gateway/sessions.json\uFF09\u3002\u5BC6\u94A5\u4E0E\u5BC6\u6587\u540C\u76EE\u5F55\uFF0C\u6574\u76EE\u5F55\u6216\u6574\u673A\u5907\u4EFD\u6CC4\u6F0F\u76F8\u5F53\u4E8E\u6CC4\u6F0F\u7968\u636E\uFF1B\u9700\u8981\u771F\u6B63\u9694\u79BB\u8BF7\u7528\u73AF\u5883\u53D8\u91CF DSH_AUTH_GATEWAY_MASTER_KEY \u6CE8\u5165\u4E3B\u5BC6\u94A5\u3002\u4FEE\u6539\u5BC6\u7801\u6216\u542F\u505C OTP \u4ECD\u4F1A\u8BA9\u5168\u90E8\u7968\u636E\u5931\u6548\u3002",
		  "persist.dialog.offBody": "\u5173\u95ED\u540E\u4F1A\u7ACB\u5373\u5220\u9664\u78C1\u76D8\u4E0A\u7684\u4F1A\u8BDD\u6587\u4EF6\uFF1B\u6B64\u540E\u91CD\u542F dsh \u9700\u8981\u91CD\u65B0\u767B\u5F55\uFF08OTP \u5DF2\u542F\u7528\u65F6\u9700\u91CD\u65B0\u5B8C\u6210 2FA\uFF09\u3002",
		  "persist.dialog.confirmOn": "\u786E\u8BA4\u5F00\u542F",
		  "persist.dialog.confirmOff": "\u786E\u8BA4\u5173\u95ED",
		  "persist.confirm.label": "\u8F93\u5165\u5F53\u524D\u767B\u5F55\u5BC6\u7801\u4EE5\u786E\u8BA4\u6B64\u53D8\u66F4",
		  "persist.confirm.placeholder": "\u5F53\u524D\u5BC6\u7801",
		  "persist.confirm.saving": "\u6B63\u5728\u4FDD\u5B58...",
		  "persist.saved.on": "\u5DF2\u5F00\u542F\uFF1A\u5F53\u524D\u4F1A\u8BDD\u5DF2\u5199\u5165\u78C1\u76D8\uFF0Cdsh \u91CD\u542F\u540E\u4ECD\u7136\u6709\u6548",
		  "persist.saved.off": "\u5DF2\u5173\u95ED\uFF1A\u78C1\u76D8\u4E0A\u7684\u4F1A\u8BDD\u6587\u4EF6\u5DF2\u5220\u9664\uFF0C\u91CD\u542F\u540E\u9700\u91CD\u65B0\u767B\u5F55",
		  "persist.saved.degraded.on": "\u8BBE\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u4F1A\u8BDD\u6587\u4EF6\u5C1A\u672A\u5199\u5165\uFF08\u78C1\u76D8\u9519\u8BEF\uFF09\u2014\u2014\u4F1A\u8BDD\u4ECD\u7136\u6709\u6548\uFF0C\u4F46\u91CD\u542F\u540E\u53EF\u80FD\u4ECD\u9700\u91CD\u65B0\u767B\u5F55\uFF1B\u4FEE\u590D\u78C1\u76D8\u540E\u53EF\u518D\u6B21\u5F00\u542F\u4EE5\u91CD\u8BD5",
		  "persist.saved.degraded.off": "\u8BBE\u7F6E\u5DF2\u4FDD\u5B58\uFF0C\u4F46\u4F1A\u8BDD\u6587\u4EF6\u672A\u80FD\u5220\u9664\uFF08\u78C1\u76D8\u9519\u8BEF\uFF09\u2014\u2014\u7968\u636E\u53EF\u80FD\u4ECD\u5728\u78C1\u76D8\u4E0A\uFF1B\u4FEE\u590D\u78C1\u76D8\u540E\u8BF7\u518D\u6B21\u5173\u95ED\u4EE5\u91CD\u8BD5",
		  "persist.failed.bad-payload": "\u8BF7\u6C42\u53C2\u6570\u65E0\u6548",
		  "persist.failed.invalid-password": "\u5F53\u524D\u5BC6\u7801\u4E0D\u6B63\u786E",
		  "persist.failed.rate-limited": "\u64CD\u4F5C\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5",
		  "persist.failed.too-many-attempts": "\u5BC6\u7801\u9519\u8BEF\u6B21\u6570\u8FC7\u591A\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5",
		  "persist.failed.storage-unavailable": "\u5F53\u524D\u90E8\u7F72\u4E0D\u652F\u6301\u9762\u677F\u4FEE\u6539\uFF08\u51ED\u636E\u8BB0\u5F55\u670D\u52A1\u4E0D\u53EF\u7528\uFF09",
		  "persist.failed.storage-failed": "\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
		  "persist.failed.network": "\u7F51\u7EDC\u9519\u8BEF\uFF0C\u672A\u4FDD\u5B58",
		  "persist.failed.onboarding": "\u8BF7\u5148\u5B8C\u6210\u5F15\u5BFC\u6D41\u7A0B\uFF08\u8BBE\u7F6E\u65B0\u5BC6\u7801\uFF09\u540E\u518D\u4FEE\u6539\u6B64\u8BBE\u7F6E",
		  "proxy.title": "\u6765\u6E90 IP \u4E0E\u53CD\u5411\u4EE3\u7406",
		  "proxy.pill.on": "\u5DF2\u542F\u7528",
		  "proxy.pill.off": "\u672A\u542F\u7528",
		  "proxy.desc": "\u7F51\u5173\u4ECE\u300C\u6765\u6E90 IP\u300D\u8BFB\u53D6\u5BA1\u8BA1\u65E5\u5FD7\u3001\u6309\u5730\u5740\u9501\u5B9A\u4E0E OTP \u9650\u6D41\u3002\u7ECF\u53CD\u5411\u4EE3\u7406\u90E8\u7F72\u65F6\uFF0C\u53EA\u6709\u5F53\u76F4\u8FDE\u5BF9\u7AEF\u547D\u4E2D\u4E0B\u65B9\u89C4\u5219\uFF0C\u7F51\u5173\u624D\u91C7\u4FE1\u4EE3\u7406\u8F6C\u53D1\u7684 x-forwarded-for / x-real-ip\uFF08\u53D6\u53F3\u8D77\u7B2C\u4E00\u4E2A\u4E0D\u53EF\u4FE1\u5730\u5740\uFF09\uFF0C\u5426\u5219\u4E00\u5F8B\u4F7F\u7528\u76F4\u8FDE\u5BF9\u7AEF\u5730\u5740\u3002",
		  "proxy.risk": "\u8F6C\u53D1\u5934\u672C\u8EAB\u53EF\u88AB\u5BA2\u6237\u7AEF\u4F2A\u9020\uFF0C\u53EA\u6709\u300C\u53D1\u51FA\u5B83\u7684\u5BF9\u7AEF\u4E0D\u53EF\u4F2A\u9020\u300D\u65F6\u624D\u53EF\u91C7\u4FE1\u3002\u8BF7\u53EA\u628A\u771F\u6B63\u8FD0\u884C\u53CD\u5411\u4EE3\u7406\u7684\u5730\u5740/\u7F51\u6BB5\u52A0\u5165\u89C4\u5219\uFF08\u5982 172.20.0.0/16\uFF09\uFF1B\u628A\u653B\u51FB\u8005\u53EF\u76F4\u8FDE\u7684\u5730\u5740\u52A0\u8FDB\u6765\uFF0C\u7B49\u4E8E\u91CD\u65B0\u6253\u5F00\u4F2A\u9020\u6765\u6E90\u3001\u7ED5\u8FC7\u9501\u5B9A\u7684\u53E3\u5B50\u3002\u89C4\u5219\u652F\u6301 IPv4/IPv6 \u5730\u5740\u3001CIDR \u7F51\u6BB5\u4E0E loopback \u7B80\u5199\uFF1B\u7559\u7A7A\u5373\u5B8C\u5168\u4E0D\u91C7\u4FE1\u8F6C\u53D1\u5934\uFF08\u4E0E\u672A\u914D\u7F6E\u65F6\u4E00\u81F4\uFF09\u3002",
		  "proxy.source.panel": "\u6765\u6E90\uFF1A\u9762\u677F\u8BBE\u7F6E\uFF08\u5DF2\u6301\u4E45\u5316\uFF0C\u4F18\u5148\u4E8E\u90E8\u7F72\u914D\u7F6E\uFF09",
		  "proxy.source.deployment": "\u6765\u6E90\uFF1A\u90E8\u7F72\u914D\u7F6E trustedProxies",
		  "proxy.rules.none": "\uFF08\u7A7A\u2014\u2014\u4E0D\u91C7\u4FE1\u4EFB\u4F55\u8F6C\u53D1\u5934\uFF09",
		  "proxy.header": "\u91C7\u4FE1\u7684\u8F6C\u53D1\u5934\uFF1A{header}\uFF08\u4EE3\u7406\u5FC5\u987B\u8986\u76D6\u6216\u8FFD\u52A0\u8BE5\u5934\uFF1B\u53E6\u4E00\u4E2A\u5934\u4E0D\u4F1A\u88AB\u8BFB\u53D6\uFF09",
		  "proxy.rules.label": "\u53D7\u4FE1\u4EE3\u7406\u89C4\u5219\uFF08\u6BCF\u884C\u4E00\u6761\uFF09",
		  "proxy.rules.placeholder": "172.20.0.0/16\n127.0.0.1\nloopback",
		  "proxy.peer": "\u5F53\u524D\u8FDE\u63A5\u7684\u5BF9\u7AEF\u5730\u5740\uFF1A{peer}",
		  "proxy.peer.add": "\u52A0\u5165\u5217\u8868",
		  "proxy.confirm.label": "\u8F93\u5165\u5F53\u524D\u767B\u5F55\u5BC6\u7801\u4EE5\u4FDD\u5B58\u6B64\u53D8\u66F4",
		  "proxy.confirm.placeholder": "\u5F53\u524D\u5BC6\u7801",
		  "proxy.confirm.saving": "\u6B63\u5728\u4FDD\u5B58...",
		  "proxy.save": "\u4FDD\u5B58",
		  "proxy.reset": "\u6062\u590D\u4E3A\u90E8\u7F72\u914D\u7F6E",
		  "proxy.saved": "\u5DF2\u4FDD\u5B58\uFF1A\u65B0\u7684\u53D7\u4FE1\u4EE3\u7406\u89C4\u5219\u5DF2\u751F\u6548\uFF08\u65E0\u9700\u91CD\u542F\uFF09",
		  "proxy.saved.reset": "\u5DF2\u6062\u590D\uFF1A\u5F53\u524D\u4F7F\u7528\u90E8\u7F72\u914D\u7F6E\u7684\u53D7\u4FE1\u4EE3\u7406\u89C4\u5219",
		  "proxy.failed.bad-payload": "\u8BF7\u6C42\u53C2\u6570\u65E0\u6548",
		  "proxy.failed.invalid-rule": "\u89C4\u5219\u65E0\u6548\uFF1A\u53EA\u652F\u6301 IPv4/IPv6 \u5730\u5740\u3001CIDR\uFF08\u5982 172.20.0.0/16\uFF09\u4E0E loopback",
		  "proxy.failed.invalid-password": "\u5F53\u524D\u5BC6\u7801\u4E0D\u6B63\u786E",
		  "proxy.failed.rate-limited": "\u64CD\u4F5C\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5",
		  "proxy.failed.too-many-attempts": "\u5BC6\u7801\u9519\u8BEF\u6B21\u6570\u8FC7\u591A\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5",
		  "proxy.failed.storage-unavailable": "\u5F53\u524D\u90E8\u7F72\u4E0D\u652F\u6301\u9762\u677F\u4FEE\u6539\uFF08\u51ED\u636E\u8BB0\u5F55\u670D\u52A1\u4E0D\u53EF\u7528\uFF09",
		  "proxy.failed.storage-failed": "\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5",
		  "proxy.failed.network": "\u7F51\u7EDC\u9519\u8BEF\uFF0C\u672A\u4FDD\u5B58",
		  "proxy.failed.onboarding": "\u8BF7\u5148\u5B8C\u6210\u5F15\u5BFC\u6D41\u7A0B\uFF08\u8BBE\u7F6E\u65B0\u5BC6\u7801\uFF09\u540E\u518D\u4FEE\u6539\u6B64\u8BBE\u7F6E",
		  "proxy.failed.sessionExpired": "\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
		  "proxy.failed.otpRequired": "\u8BF7\u5148\u5B8C\u6210\u53CC\u56E0\u7D20\u9A8C\u8BC1",
		  "proxy.failed.change-in-progress": "\u53E6\u4E00\u4E2A\u4FDD\u5B58\u6B63\u5728\u8FDB\u884C\uFF0C\u8BF7\u7A0D\u5019",
		  "about.title": "\u5173\u4E8E",
		  "about.version": "\u5F53\u524D\u7248\u672C",
		  "about.unknown": "\u672A\u77E5",
		  "about.repository": "\u4ED3\u5E93",
		  "about.repositoryLink": "GitHub",
		  "about.checking": "\u6B63\u5728\u68C0\u67E5\u66F4\u65B0...",
		  "about.check": "\u68C0\u67E5\u66F4\u65B0",
		  "about.upToDate": "\u5DF2\u662F\u6700\u65B0\u7248\u672C",
		  "about.updateAvailable": "\u53D1\u73B0\u65B0\u7248\u672C v{version}",
		  "about.releaseNotes": "\u67E5\u770B\u66F4\u65B0",
		  "about.checkFailed": "\u6682\u65F6\u65E0\u6CD5\u68C0\u67E5\u66F4\u65B0",
		  "dialog.title": "\u8BBE\u7F6E OTP \u9A8C\u8BC1\u5668",
		  "dialog.desc": "\u4F7F\u7528 Google Authenticator\u3001Authy \u6216\u5176\u4ED6 TOTP \u5E94\u7528\u626B\u63CF\u4EE5\u4E0B\u4E8C\u7EF4\u7801\uFF1A",
		  "dialog.secret": "\u5BC6\u94A5\uFF08\u624B\u52A8\u8F93\u5165\u7528\uFF09",
		  "dialog.code": "\u8F93\u5165\u9A8C\u8BC1\u7801\u4EE5\u5B8C\u6210\u8BBE\u7F6E",
		  "dialog.codePlaceholder": "{digits}\u4F4D\u9A8C\u8BC1\u7801",
		  "dialog.verify": "\u9A8C\u8BC1\u5E76\u542F\u7528",
		  "dialog.verifying": "\u9A8C\u8BC1\u4E2D...",
		  "dialog.cancel": "\u53D6\u6D88",
		  "dialog.enabledDesc": "\u6240\u6709\u4F1A\u8BDD\u5DF2\u4E0B\u7EBF\u3002\u8BF7\u4FDD\u5B58\u4EE5\u4E0B\u4E00\u6B21\u6027\u5907\u4EFD\u4EE3\u7801\uFF08\u6BCF\u4E2A\u53EA\u80FD\u4F7F\u7528\u4E00\u6B21\uFF09\uFF0C\u7136\u540E\u91CD\u65B0\u767B\u5F55\u3002",
		  "dialog.backupCodesTitle": "\u5907\u4EFD\u4EE3\u7801",
		  "dialog.doneBtn": "\u5B8C\u6210\u5E76\u91CD\u65B0\u767B\u5F55",
		  "status.otpEnabled": "OTP \u5DF2\u542F\u7528",
		  "status.otpDisabled": "OTP \u5DF2\u7981\u7528",
		  "status.otpDisabledSignIn": "OTP \u5DF2\u7981\u7528\uFF0C\u6240\u6709\u4F1A\u8BDD\u5DF2\u4E0B\u7EBF\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
		  "status.passwordChanged": "\u5BC6\u7801\u4FEE\u6539\u6210\u529F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
		  "error.loadSettings": "\u52A0\u8F7D\u5931\u8D25: {message}",
		  "error.sessionExpired": "\u767B\u5F55\u72B6\u6001\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55",
		  "error.enableOtp": "\u542F\u7528\u5931\u8D25: {message}",
		  "error.disableOtp": "\u7981\u7528\u5931\u8D25: {message}",
		  "error.disableOtpInvalid": "\u9A8C\u8BC1\u7801\u9519\u8BEF\u6216\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u4F7F\u7528\u8BA4\u8BC1\u5668\u4E2D\u7684\u6700\u65B0\u9A8C\u8BC1\u7801\u91CD\u8BD5\u3002",
		  "error.disableOtpStorage": "\u7981\u7528\u5931\u8D25\uFF1A\u65E0\u6CD5\u5220\u9664 OTP \u8BB0\u5F55\uFF08\u78C1\u76D8\u9519\u8BEF\uFF09\uFF0COTP \u4ECD\u5904\u4E8E\u542F\u7528\u72B6\u6001",
		  "error.verifyOtp": "\u9A8C\u8BC1\u5931\u8D25: {message}",
		  "error.changePassword": "\u4FEE\u6539\u5931\u8D25: {message}",
		  "error.logout": "\u9000\u51FA\u5931\u8D25: {message}",
		  "signout.failed.title": "\u672C\u6D4F\u89C8\u5668\u5DF2\u9000\u51FA\uFF0C\u4F46\u78C1\u76D8\u540A\u9500\u672A\u5B8C\u6210",
		  "signout.failed.body": "\u670D\u52A1\u5668\u5DF2\u6E05\u9664\u672C\u6D4F\u89C8\u5668\u7684\u4F1A\u8BDD Cookie\uFF0C\u4F46\u4F1A\u8BDD\u6587\u4EF6\u672A\u80FD\u66F4\u65B0\u2014\u2014\u91CD\u542F\u540E\u8BE5\u7968\u636E\u53EF\u80FD\u6062\u590D\u3002\u8BF7\u5230\u767B\u5F55\u9875\u91CD\u65B0\u767B\u5F55\uFF1B\u82E5\u95EE\u9898\u6301\u7EED\uFF0C\u5220\u9664 $DSH_HOME/auth-gateway/sessions.json \u540E\u91CD\u8BD5\u3002",
		  "signout.failed.action": "\u524D\u5F80\u767B\u5F55\u9875",
		  "error.otpCodeMissing": "\u8BF7\u8F93\u5165\u5F53\u524D\u9A8C\u8BC1\u7801\u6216\u5907\u4EFD\u4EE3\u7801",
		  "error.otpCodeLength": "\u8BF7\u8F93\u5165 {digits} \u4F4D\u9A8C\u8BC1\u7801",
		  "error.passwordMismatch": "\u4E24\u6B21\u8F93\u5165\u7684\u5BC6\u7801\u4E0D\u4E00\u81F4",
		  "error.passwordTooShort": "\u5BC6\u7801\u81F3\u5C11\u9700\u8981 8 \u4F4D",
		  "error.unknown": "\u672A\u77E5\u9519\u8BEF",
		  "error.invalidCode": "\u9A8C\u8BC1\u7801\u9519\u8BEF"
		};
		var en = {
		  "nav": "Authentication Settings",
		  "header.desc": "Manage the login password, two-factor authentication and the active session.",
		  "detail.guide.title": "Manage authentication settings",
		  "detail.guide.body": "Password, two-factor and Cookie-Security controls live under Authentication Settings in the Settings menu: open Settings from the sidebar foot, then pick Authentication Settings.",
		  "loading": "Loading...",
		  "otp.title": "Two-factor authentication (OTP)",
		  "otp.enabled": "Enabled",
		  "otp.disabled": "Disabled",
		  "otp.desc": "When enabled, login requires a password plus a verification code; works with Google Authenticator, Authy and other TOTP apps, and provides one-time backup codes.",
		  "otp.enable": "Enable OTP",
		  "otp.disable": "Disable OTP",
		  "otp.disable.confirm": "Enter the current {digits}-digit code or an unused backup code to confirm:",
		  "otp.disable.confirmBtn": "Disable",
		  "otp.disable.progress": "Disabling...",
		  "otp.codePlaceholder": "Code or backup code",
		  "password.title": "Login password",
		  "password.desc": "All sessions will be revoked and you will need to sign in again.",
		  "password.change": "Change password",
		  "password.old": "Current password",
		  "password.new": "New password (8+ chars, mixed case or special)",
		  "password.confirm": "Confirm new password",
		  "password.submit": "Update",
		  "password.progress": "Updating...",
		  "session.title": "Session Management",
		  "session.loggedIn": "Signed in",
		  "session.desc": "Sessions last 30 days; a dsh restart signs everyone out.",
		  "session.logout": "Sign out",
		  "cookie.title": "Cookie Security",
		  "cookie.pill.effective": "Secure on",
		  "cookie.pill.ineffective": "Secure off",
		  "cookie.pill.off": "Disabled",
		  "cookie.desc": "The Secure attribute lets the browser send the session cookie over an encrypted (HTTPS) link only; forcing it on a plain-HTTP link breaks the login instead of protecting it.",
		  "cookie.state.auto-https": "Auto mode: this connection is HTTPS, so Secure is in effect.",
		  "cookie.state.auto-http": "Auto mode: this connection is plain HTTP, so Secure is off; it engages automatically once TLS (reverse proxy or certificate) fronts the gateway.",
		  "cookie.state.forced-https": "Forced on: HTTPS connection, Secure is in effect.",
		  "cookie.state.forced-http": "Forced on, but this connection is plain HTTP: the browser will refuse to store the Secure cookie and logins fail immediately \u2014 enable TLS first, or set the config back to auto.",
		  "cookie.state.off": "Explicitly off: the cookie may travel in clear text (trusted LAN only; any listener on the link can capture the session).",
		  "cookie.configHint": "Controlled by the deployment config cookieSecure (auto / true / false; current: {mode})",
		  "cookie.source.panel": "Source: panel override (persisted, takes precedence over the deployment config; \u201CRestore deployment config\u201D undoes it)",
		  "cookie.source.deployment": "Source: deployment config",
		  "cookie.edit.mode.auto": "Auto (follow the connection)",
		  "cookie.edit.mode.true": "Force on",
		  "cookie.edit.mode.false": "Off",
		  "cookie.edit.save": "Save",
		  "cookie.edit.saving": "Saving...",
		  "cookie.edit.saved": "Saved \u2014 the new policy applies immediately",
		  "cookie.edit.saved.with-hint": "Saved \u2014 the new policy applies immediately {hint}",
		  "cookie.edit.restored": "Restored \u2014 the deployment config rules again",
		  "cookie.edit.restored.with-hint": "Restored \u2014 the deployment config rules again {hint}",
		  "cookie.edit.reset": "Restore deployment config",
		  "cookie.edit.failed.invalid-mode": "Invalid mode value",
		  "cookie.edit.failed.force-secure-requires-tls": "This entry is not TLS \u2014 the server refuses to force Secure on",
		  "cookie.edit.failed.storage-unavailable": "This deployment cannot store panel changes (credential-record service unavailable)",
		  "cookie.edit.failed.storage-failed": "Save failed \u2014 retry later",
		  "cookie.edit.failed.network": "Network error \u2014 not saved",
		  "cookie.save.warn.force-on-http": "This entry is not TLS: forcing Secure on breaks logins over this plaintext entry (browsers refuse to store Secure cookies). Use an HTTPS entry instead, or front the gateway with TLS (a reverse proxy must forward X-Forwarded-Proto: https).",
		  "cookie.save.note.secure-leftover": "Note: if this browser previously reached the gateway over HTTPS, a Secure session cookie may still be stored \u2014 a plaintext entry cannot overwrite it. Repeat this change from an HTTPS entry, or clear this site's cookies in the browser.",
		  "cookieName.title": "Session cookie name",
		  "cookieName.desc": "Independent gateways on the same hostname need different names so their browser sessions do not overwrite each other. The default is dsh_auth.",
		  "cookieName.label": "Cookie name",
		  "cookieName.current": "Current name: {name}",
		  "cookieName.rules": "1\u2013128 RFC 6265 token characters, case-sensitive. Names cannot start with __Host-, __Secure- or __Http-.",
		  "cookieName.source.panelShort": "Panel setting",
		  "cookieName.source.deploymentShort": "Deployment config",
		  "cookieName.source.panel": "Source: panel setting (persisted, takes precedence over the deployment config)",
		  "cookieName.source.deployment": "Source: deployment config (cookieName: {name})",
		  "cookieName.save": "Change name",
		  "cookieName.saving": "Changing...",
		  "cookieName.reset": "Restore deployment config",
		  "cookieName.restored": "Restored to the deployment config",
		  "cookieName.saved": "Saved (name unchanged \u2014 no need to sign in again)",
		  "cookieName.status.relogin": "Session cookie name changed. Every device was signed out; taking you to the login page...",
		  "cookieName.failed.invalid-cookie-name": "Invalid name: use 1\u2013128 RFC 6265 token characters and do not start with __Host-, __Secure- or __Http-.",
		  "cookieName.failed.change-in-progress": "Another name change is in progress \u2014 try again shortly.",
		  "cookieName.failed.rate-limited": "Too many attempts \u2014 try again later",
		  "cookieName.failed.storage-unavailable": "This deployment cannot store panel changes (credential-record service unavailable)",
		  "cookieName.failed.storage-failed": "Save failed \u2014 retry later",
		  "cookieName.failed.network": "Network error \u2014 not saved",
		  "cookieName.failed.unauthenticated": "Your session has expired \u2014 sign in again",
		  "cookieName.failed.otp-required": "Complete OTP verification first",
		  "cookieName.failed.onboarding-required": "Finish onboarding first",
		  "cookieName.failed.session-revoke-failed": "The name changed, but the session revocation could not be persisted: old tickets may still be on disk. Sign in again; if this persists, delete $DSH_HOME/auth-gateway/sessions.json and retry.",
		  "cookieName.failed.epoch-unavailable": "The cookie-name epoch record is unavailable, so renaming is unsafe. Repair or delete the dsh-auth-gateway/cookie-name credential record, delete $DSH_HOME/auth-gateway/sessions.json, and restart the gateway.",
		  "cookieName.dialog.title": "Change the session cookie name",
		  "cookieName.dialog.resetTitle": "Restore the deployment cookie name",
		  "cookieName.dialog.body": "Change the session cookie name from {from} to {to}.",
		  "cookieName.dialog.consequence": "After this change, every device signed in to this gateway \u2014 including this one \u2014 must sign in again.",
		  "cookieName.dialog.confirm": "Change and sign in again",
		  "cookieName.dialog.confirmReset": "Restore and sign in again",
		  "cookieName.dialog.saving": "Changing...",
		  "persist.title": "Session persistence",
		  "persist.pill.on": "On",
		  "persist.pill.off": "Off",
		  "persist.desc": "When on, signed-in sessions survive a dsh restart, so nobody is signed out by a plugin upgrade, a config change or a machine reboot. Off by default: sessions live in memory only.",
		  "persist.risk": "Turning this on writes login tickets valid for up to 30 days to $DSH_HOME/auth-gateway/sessions.json, sealed with AES-256-GCM. The key sits in the same directory, so a whole-directory or whole-machine backup leak is a ticket leak; for real isolation inject the master key through DSH_AUTH_GATEWAY_MASTER_KEY. Changing the password or enabling/disabling OTP invalidates every ticket at once.",
		  "persist.source.panel": "Source: panel setting (persisted, takes precedence over the deployment config)",
		  "persist.source.deployment": "Source: deployment config sessionPersistence",
		  "persist.toggle.label": "Keep sessions across a dsh restart",
		  "persist.toggle.hint": "The switch opens a confirmation dialog and asks for your current password.",
		  "persist.dialog.onTitle": "Turn on session persistence",
		  "persist.dialog.offTitle": "Turn off session persistence",
		  "persist.dialog.onBody": "When on, login tickets valid for up to 30 days are written to disk, sealed with AES-256-GCM ($DSH_HOME/auth-gateway/sessions.json). The key sits next to the ciphertext, so a whole-directory or whole-machine backup leak is a ticket leak; for real isolation inject the master key through DSH_AUTH_GATEWAY_MASTER_KEY. Changing the password or enabling/disabling OTP still invalidates every ticket.",
		  "persist.dialog.offBody": "When off, the session file is deleted immediately; a dsh restart then requires signing in again (with 2FA redone when OTP is enabled).",
		  "persist.dialog.confirmOn": "Turn on",
		  "persist.dialog.confirmOff": "Turn off",
		  "persist.confirm.label": "Enter the current login password to confirm this change",
		  "persist.confirm.placeholder": "Current password",
		  "persist.confirm.saving": "Saving...",
		  "persist.saved.on": "Enabled \u2014 the live sessions were written to disk and survive a dsh restart",
		  "persist.saved.off": "Disabled \u2014 the session file was deleted; a restart signs everyone out",
		  "persist.saved.degraded.on": "Saved, but the session file was not written (disk error) \u2014 the live sessions stay valid, but a restart may still sign you out; turn it on again to retry once the disk is fixed",
		  "persist.saved.degraded.off": "Saved, but the session file could not be deleted (disk error) \u2014 tickets may still be on disk; turn it off again to retry once the disk is fixed",
		  "persist.failed.bad-payload": "Invalid request payload",
		  "persist.failed.invalid-password": "The current password is incorrect",
		  "persist.failed.rate-limited": "Too many attempts \u2014 try again later",
		  "persist.failed.too-many-attempts": "Too many wrong passwords \u2014 try again later",
		  "persist.failed.storage-unavailable": "This deployment cannot store panel changes (credential-record service unavailable)",
		  "persist.failed.storage-failed": "Save failed \u2014 retry later",
		  "persist.failed.network": "Network error \u2014 not saved",
		  "persist.failed.onboarding": "Finish onboarding (set your own password) before changing this setting",
		  "proxy.title": "Source IP & reverse proxies",
		  "proxy.pill.on": "On",
		  "proxy.pill.off": "Off",
		  "proxy.desc": "The gateway reads the source IP used by the audit log, the per-address lockout and OTP rate limiting. Behind a reverse proxy it trusts the proxy-forwarded x-forwarded-for / x-real-ip (first untrusted hop from the right) ONLY when the direct socket peer matches a rule below; otherwise the socket peer is used.",
		  "proxy.risk": "A forwarding header is client-controlled and may only be trusted when the peer sending it cannot be forged. Add only the addresses/ranges that actually run your reverse proxy (e.g. 172.20.0.0/16); adding an address an attacker can connect from re-opens source spoofing and lockout bypass. Rules accept IPv4/IPv6 addresses, CIDR ranges and the loopback shorthand; an empty list trusts no forwarding header (the default behaviour).",
		  "proxy.source.panel": "Source: panel setting (persisted, takes precedence over the deployment config)",
		  "proxy.source.deployment": "Source: deployment config trustedProxies",
		  "proxy.rules.none": "(empty \u2014 no forwarding header is trusted)",
		  "proxy.header": "Trusted forwarding header: {header} \u2014 your proxy must overwrite or append it; the other header is never read",
		  "proxy.rules.label": "Trusted proxy rules (one per line)",
		  "proxy.rules.placeholder": "172.20.0.0/16\n127.0.0.1\nloopback",
		  "proxy.peer": "Socket peer of this connection: {peer}",
		  "proxy.peer.add": "Add to list",
		  "proxy.confirm.label": "Enter the current login password to save this change",
		  "proxy.confirm.placeholder": "Current password",
		  "proxy.confirm.saving": "Saving...",
		  "proxy.save": "Save",
		  "proxy.reset": "Restore deployment config",
		  "proxy.saved": "Saved \u2014 the new trusted-proxy rules are live (no restart needed)",
		  "proxy.saved.reset": "Restored \u2014 the deployment trustedProxies rules are in effect",
		  "proxy.failed.bad-payload": "Invalid request payload",
		  "proxy.failed.invalid-rule": "Invalid rule: IPv4/IPv6 addresses, CIDR (e.g. 172.20.0.0/16) and loopback only",
		  "proxy.failed.invalid-password": "The current password is incorrect",
		  "proxy.failed.rate-limited": "Too many attempts \u2014 try again later",
		  "proxy.failed.too-many-attempts": "Too many wrong passwords \u2014 try again later",
		  "proxy.failed.storage-unavailable": "This deployment cannot store panel changes (credential-record service unavailable)",
		  "proxy.failed.storage-failed": "Save failed \u2014 retry later",
		  "proxy.failed.network": "Network error \u2014 not saved",
		  "proxy.failed.onboarding": "Finish onboarding (set your own password) before changing this setting",
		  "proxy.failed.sessionExpired": "Your session has expired \u2014 sign in again",
		  "proxy.failed.otpRequired": "Complete two-factor verification first",
		  "proxy.failed.change-in-progress": "Another save is in progress \u2014 try again in a moment",
		  "about.title": "About",
		  "about.version": "Current version",
		  "about.unknown": "unknown",
		  "about.repository": "Repository",
		  "about.repositoryLink": "GitHub",
		  "about.checking": "Checking for updates...",
		  "about.check": "Check for updates",
		  "about.upToDate": "Up to date",
		  "about.updateAvailable": "New version v{version} available",
		  "about.releaseNotes": "View release",
		  "about.checkFailed": "Update check unavailable",
		  "dialog.title": "Set up OTP authenticator",
		  "dialog.desc": "Scan the QR code with Google Authenticator, Authy or another TOTP app:",
		  "dialog.secret": "Secret key (for manual entry)",
		  "dialog.code": "Enter the code to finish setup",
		  "dialog.codePlaceholder": "{digits}-digit code",
		  "dialog.verify": "Verify & enable",
		  "dialog.verifying": "Verifying...",
		  "dialog.cancel": "Cancel",
		  "dialog.enabledDesc": "All sessions were signed out. Save these one-time backup codes (each can be used once), then sign in again.",
		  "dialog.backupCodesTitle": "Backup codes",
		  "dialog.doneBtn": "Done \u2014 sign in again",
		  "status.otpEnabled": "OTP enabled",
		  "status.otpDisabled": "OTP disabled",
		  "status.otpDisabledSignIn": "OTP disabled \u2014 all sessions were signed out, please sign in again",
		  "status.passwordChanged": "Password updated \u2014 please sign in again",
		  "error.loadSettings": "Failed to load: {message}",
		  "error.sessionExpired": "Your session has expired \u2014 sign in again",
		  "error.enableOtp": "Failed to enable: {message}",
		  "error.disableOtp": "Failed to disable: {message}",
		  "error.disableOtpInvalid": "Invalid or expired code \u2014 use the latest code from your authenticator and try again.",
		  "error.disableOtpStorage": "Failed to disable: the OTP record could not be removed (disk error); OTP is still enabled",
		  "error.verifyOtp": "Verification failed: {message}",
		  "error.changePassword": "Failed to update: {message}",
		  "error.logout": "Failed to sign out: {message}",
		  "signout.failed.title": "This browser is signed out, but revocation was not completed on disk",
		  "signout.failed.body": "The server cleared this browser session cookie, but the session file could not be updated \u2014 the ticket may come back after a restart. Sign in again from the login page; if this persists, delete $DSH_HOME/auth-gateway/sessions.json and retry.",
		  "signout.failed.action": "Go to the login page",
		  "error.otpCodeMissing": "Enter the current code or a backup code",
		  "error.otpCodeLength": "Enter the {digits}-digit code",
		  "error.passwordMismatch": "Passwords do not match",
		  "error.passwordTooShort": "Password must be at least 8 characters",
		  "error.unknown": "Unknown error",
		  "error.invalidCode": "Invalid code"
		};

		// client/src/styles.js
		var T = {
		  bg1: "var(--dsw-alias-bg-layer-1)",
		  bg2: "var(--dsw-alias-bg-layer-2)",
		  border: "var(--dsw-alias-border-l2)",
		  textPrimary: "var(--dsw-alias-label-primary)",
		  textSecondary: "var(--dsw-alias-label-secondary)",
		  textTertiary: "var(--dsw-alias-label-tertiary)",
		  brand: "var(--dsw-alias-brand-primary)",
		  primaryFill: "var(--dsw-alias-button-primary-fill)",
		  primaryHover: "var(--dsw-alias-button-primary-hover)",
		  primaryForeground: "var(--dsw-alias-label-primary-foreground)",
		  hover: "var(--dsw-alias-interactive-bg-hover)",
		  hoverDanger: "var(--dsw-alias-interactive-bg-hover-danger)",
		  // The two tokens dsh's own dropdown triggers are built from (its
		  // `<name>_selector` rule): a soft module surface rather than a bordered
		  // field, with `interactive-bg-hover` as the hover fill. Sourcing them by
		  // name keeps the panel on the host's theme instead of a copied hex.
		  bgModule: "var(--dsw-alias-bg-module-platform)",
		  radiusMd: "var(--dsw-radius-md)",
		  danger: "var(--dsw-alias-state-error-primary)",
		  dangerSoft: "var(--dsw-alias-state-error-secondary)",
		  success: "var(--dsw-alias-state-success-primary)",
		  successBg: "var(--dsw-alias-state-success-tertiary)",
		  shadow3: "var(--dsw-shadow-lv3)",
		  mask1: "var(--dsw-alias-bg-mask-1)",
		  maskBlur: "var(--dsw-mask-blur)",
		  fontCode: "var(--ds-font-family-code)"
		};
		var TYPE = {
		  /** Card titles. */
		  title: { fontSize: "14px", lineHeight: "22px", fontWeight: 500, color: T.textPrimary },
		  /** Body copy inside a card. */
		  body: { fontSize: "13px", lineHeight: "20px", color: T.textSecondary },
		  /** Secondary state lines, hints, footnotes. */
		  caption: { fontSize: "12px", lineHeight: "18px", color: T.textTertiary },
		  /** Section heading above the cards. */
		  heading: { fontSize: "16px", lineHeight: "24px", fontWeight: 500, color: T.textPrimary }
		};
		var STACK_GAP = "12px";
		var CARD = {
		  background: T.bg1,
		  border: `1px solid ${T.border}`,
		  borderRadius: "12px",
		  padding: "16px",
		  marginBottom: STACK_GAP
		};
		var CARD_TITLE = TYPE.title;
		var DESC = { ...TYPE.body, margin: "0 0 12px" };
		var INPUT = {
		  height: "32px",
		  padding: "0 12px",
		  borderRadius: "8px",
		  border: `1px solid ${T.border}`,
		  background: T.bg1,
		  color: T.textPrimary,
		  fontSize: "14px",
		  lineHeight: "22px",
		  outline: "none",
		  width: "100%",
		  boxSizing: "border-box",
		  fontFamily: "inherit",
		  transition: "border-color .15s ease"
		};
		var focusProps = {
		  onFocus: (e) => {
		    e.currentTarget.style.borderColor = T.brand;
		  },
		  onBlur: (e) => {
		    e.currentTarget.style.borderColor = "";
		  }
		};
		var CARD_HEAD = {
		  display: "flex",
		  alignItems: "center",
		  gap: "8px",
		  marginBottom: "4px"
		};
		var CARD_HEAD_TIGHT = { ...CARD_HEAD, marginBottom: "2px" };
		var INNER_BOX = {
		  display: "flex",
		  flexDirection: "column",
		  gap: "10px",
		  padding: "12px",
		  background: T.bg2,
		  borderRadius: "10px",
		  border: `1px solid ${T.border}`
		};
		var ROW = { display: "flex", gap: "8px" };
		var SIDE_BOX = {
		  flex: "1 1 0",
		  minWidth: "200px",
		  display: "flex",
		  flexDirection: "column",
		  border: `1px solid ${T.border}`,
		  borderRadius: "10px",
		  padding: "12px"
		};
		var CARD_FOOT = { marginTop: "auto", paddingTop: "8px" };
		var DESC_TIGHT = { ...DESC, margin: "0 0 10px" };
		var DESC_FLUSH = { ...DESC, margin: 0 };
		var FIELD_LABEL = {
		  fontSize: "12px",
		  lineHeight: "18px",
		  fontWeight: 500,
		  color: T.textSecondary,
		  marginBottom: "6px"
		};
		var BLOCK_16 = { margin: "16px 0" };
		var DIVIDER = { height: "1px", background: T.border, margin: "12px 0" };
		var CALLOUT = {
		  display: "flex",
		  gap: "8px",
		  alignItems: "flex-start",
		  padding: "10px 12px",
		  borderRadius: "10px",
		  background: T.bg2,
		  border: `1px solid ${T.border}`
		};
		var META_ROW = {
		  display: "flex",
		  flexWrap: "wrap",
		  gap: "4px 8px",
		  alignItems: "baseline",
		  ...TYPE.caption
		};
		var TOGGLE_ROW = {
		  display: "flex",
		  alignItems: "center",
		  justifyContent: "space-between",
		  gap: "12px",
		  padding: "2px 0"
		};

		// client/src/ui.jsx
		var import_jsx_runtime = require("react/jsx-runtime");
		function Icon({ name, size = 16, color = "currentColor", style }) {
		  const paths = {
		    // Padlock: the login gate itself. Proportions matter more than the box: a
		    // body wider than ~1.4:1 with a short, narrow shackle reads as a suitcase,
		    // not a lock (the first pass here was 11.4 x 7 with the shackle arc sitting
		    // straight on the lid, and it read as exactly that). Body 9.2 x 7.5
		    // (1.23:1), corner radius 21% of the height, shackle 58% of the body width
		    // with legs long enough (legs + radius = 5.2) that the U is legible at 16px.
		    lock: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "3.4", y: "6.85", width: "9.2", height: "7.5", rx: "1.55" }),
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M5.35 6.85V4.3a2.65 2.65 0 0 1 5.3 0v2.55" })
		    ] }),
		    // Key: the password.
		    key: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "5.6", cy: "10.4", r: "2.4" }),
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M7.3 8.7l5.4-5.4M10.6 5.4l1.7 1.7M12.7 3.3l1.7 1.7" })
		    ] }),
		    // Shield: transport/cookie protection.
		    shield: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M8 2.2l5.7 2.1v4.2c0 3.3-2.3 6-5.7 7.3-3.4-1.3-5.7-4-5.7-7.3V4.3z" }),
		    // Two overlapping rounded squares: the live session.
		    session: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "2.2", y: "2.2", width: "7.8", height: "7.8", rx: "1.7" }),
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("rect", { x: "6", y: "6", width: "7.8", height: "7.8", rx: "1.7" })
		    ] }),
		    // Circled i: about / neutral note.
		    info: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("circle", { cx: "8", cy: "8", r: "6.2" }),
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M8 7.2v4.2M8 5.1v.3" })
		    ] }),
		    // Triangle: a consequence the operator must read before acting.
		    alert: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M8 2.6l6.2 10.9H1.8z" }),
		      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("path", { d: "M8 6.9v4M8 12.6v.3" })
		    ] })
		  };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		    "svg",
		    {
		      width: size,
		      height: size,
		      viewBox: "0 0 16 16",
		      fill: "none",
		      "aria-hidden": "true",
		      stroke: color,
		      strokeWidth: "1.3",
		      strokeLinecap: "round",
		      strokeLinejoin: "round",
		      style: { flexShrink: 0, display: "block", ...style },
		      children: paths[name] ?? paths.info
		    }
		  );
		}
		function Button({ variant = "primary", disabled, onClick, children, full, style, autoFocus }) {
		  const kinds = {
		    primary: { background: T.primaryFill, color: T.primaryForeground, hover: T.primaryHover },
		    ghost: { background: "transparent", color: T.textPrimary, hover: T.hover },
		    outline: { background: "transparent", color: T.textPrimary, hover: T.hover, border: `1px solid ${T.border}` },
		    danger: { background: T.danger, color: "#fff", hover: T.dangerSoft },
		    dangerOutline: { background: "transparent", color: T.danger, hover: T.hoverDanger, border: `1px solid ${T.danger}` }
		  };
		  const k = kinds[variant];
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		    "button",
		    {
		      type: "button",
		      disabled,
		      autoFocus,
		      onClick,
		      onMouseEnter: (e) => {
		        if (!disabled) e.currentTarget.style.background = k.hover;
		      },
		      onMouseLeave: (e) => {
		        if (!disabled) e.currentTarget.style.background = k.background;
		      },
		      style: {
		        display: "inline-flex",
		        alignItems: "center",
		        justifyContent: "center",
		        gap: "6px",
		        height: "32px",
		        padding: "0 14px",
		        borderRadius: "8px",
		        fontSize: "13px",
		        lineHeight: "20px",
		        fontWeight: 500,
		        cursor: disabled ? "not-allowed" : "pointer",
		        border: "none",
		        fontFamily: "inherit",
		        boxSizing: "border-box",
		        transition: "background .15s ease",
		        ...k,
		        ...full ? { width: "100%" } : {},
		        ...disabled ? { opacity: 0.5 } : {},
		        ...style
		      },
		      children
		    }
		  );
		}
		function Switch({ checked, disabled, onChange, label }) {
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		    "button",
		    {
		      type: "button",
		      role: "switch",
		      "aria-checked": checked,
		      "aria-label": label,
		      disabled,
		      onClick: () => {
		        if (!disabled) onChange(!checked);
		      },
		      style: {
		        position: "relative",
		        width: "36px",
		        height: "20px",
		        padding: 0,
		        flexShrink: 0,
		        borderRadius: "10px",
		        border: "none",
		        cursor: disabled ? "not-allowed" : "pointer",
		        background: checked ? T.brand : T.border,
		        opacity: disabled ? 0.5 : 1,
		        transition: "background .15s ease",
		        fontFamily: "inherit"
		      },
		      children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
		        "span",
		        {
		          "aria-hidden": "true",
		          style: {
		            position: "absolute",
		            top: "2px",
		            left: checked ? "18px" : "2px",
		            width: "16px",
		            height: "16px",
		            borderRadius: "8px",
		            background: "#fff",
		            boxShadow: "0 1px 2px rgba(0,0,0,.25)",
		            transition: "left .15s ease"
		          }
		        }
		      )
		    }
		  );
		}
		function Pill({ children, tone = "neutral" }) {
		  const toneStyle = tone === "success" ? { color: T.success, background: T.successBg } : tone === "warn" ? { color: T.danger, background: T.dangerSoft } : { color: T.textSecondary, background: T.hover };
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { style: {
		    display: "inline-flex",
		    alignItems: "center",
		    height: "22px",
		    padding: "0 10px",
		    borderRadius: "11px",
		    fontSize: "12px",
		    lineHeight: "18px",
		    ...toneStyle
		  }, children });
		}
		function StatusBanner({ status, compact = false }) {
		  if (!status) return null;
		  const ok = status.type === "success";
		  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { style: compact ? {
		    margin: "12px 0",
		    padding: "8px 12px",
		    borderRadius: "8px",
		    fontSize: "12px",
		    lineHeight: "18px",
		    background: ok ? T.successBg : T.hoverDanger,
		    color: ok ? T.success : T.danger
		  } : {
		    marginTop: "12px",
		    padding: "10px 14px",
		    borderRadius: "10px",
		    fontSize: "13px",
		    lineHeight: "20px",
		    background: ok ? T.successBg : T.hoverDanger,
		    color: ok ? T.success : T.danger
		  }, children: status.message });
		}

		// client/src/otp-card.jsx
		var import_jsx_runtime2 = require("react/jsx-runtime");
		function OtpCard({
		  t,
		  enabled,
		  digits,
		  enabling,
		  onEnable,
		  showDisable,
		  onShowDisable,
		  code,
		  onCodeChange,
		  disabling,
		  onDisable,
		  onCancelDisable
		}) {
		  return /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { style: CARD, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { style: CARD_HEAD, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Icon, { name: "lock", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("span", { style: CARD_TITLE, children: t("otp.title") }),
		      enabled ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Pill, { tone: "success", children: t("otp.enabled") }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Pill, { children: t("otp.disabled") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { style: DESC, children: t("otp.desc") }),
		    !enabled ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Button, { variant: "primary", onClick: onEnable, disabled: enabling, children: t("otp.enable") }) : !showDisable ? /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Button, { variant: "dangerOutline", onClick: onShowDisable, children: t("otp.disable") }) : /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { style: INNER_BOX, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)("p", { style: { margin: 0, fontSize: "13px", lineHeight: "20px", color: T.textSecondary }, children: t("otp.disable.confirm", { digits }) }),
		      /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(
		        "input",
		        {
		          type: "text",
		          placeholder: t("otp.codePlaceholder"),
		          value: code,
		          onChange: (e) => onCodeChange(e.target.value),
		          style: INPUT,
		          autoFocus: true,
		          disabled: disabling,
		          ...focusProps,
		          onKeyDown: (e) => {
		            if (e.key === "Enter" && !disabling && code.trim()) onDisable();
		          }
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime2.jsxs)("div", { style: ROW, children: [
		        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Button, { variant: "danger", onClick: onDisable, disabled: disabling, children: disabling ? t("otp.disable.progress") : t("otp.disable.confirmBtn") }),
		        /* @__PURE__ */ (0, import_jsx_runtime2.jsx)(Button, { variant: "outline", onClick: onCancelDisable, children: t("dialog.cancel") })
		      ] })
		    ] })
		  ] });
		}

		// client/src/password-card.jsx
		var import_jsx_runtime3 = require("react/jsx-runtime");
		function PasswordCard({
		  t,
		  open,
		  changing,
		  oldPassword,
		  newPassword,
		  confirmPassword,
		  onOpen,
		  onCancel,
		  onOldChange,
		  onNewChange,
		  onConfirmChange,
		  onSubmit
		}) {
		  return /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { style: SIDE_BOX, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { style: CARD_HEAD_TIGHT, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Icon, { name: "key", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("span", { style: CARD_TITLE, children: t("password.title") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("p", { style: DESC_TIGHT, children: t("password.desc") }),
		    /* @__PURE__ */ (0, import_jsx_runtime3.jsx)("div", { style: CARD_FOOT, children: !open ? /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Button, { variant: "primary", onClick: onOpen, children: t("password.change") }) : /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { style: INNER_BOX, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
		        "input",
		        {
		          type: "password",
		          placeholder: t("password.old"),
		          value: oldPassword,
		          onChange: (e) => onOldChange(e.target.value),
		          style: INPUT,
		          ...focusProps
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
		        "input",
		        {
		          type: "password",
		          placeholder: t("password.new"),
		          value: newPassword,
		          onChange: (e) => onNewChange(e.target.value),
		          style: INPUT,
		          ...focusProps
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(
		        "input",
		        {
		          type: "password",
		          placeholder: t("password.confirm"),
		          value: confirmPassword,
		          onChange: (e) => onConfirmChange(e.target.value),
		          style: INPUT,
		          ...focusProps,
		          onKeyDown: (e) => {
		            if (e.key === "Enter") onSubmit();
		          }
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime3.jsxs)("div", { style: ROW, children: [
		        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Button, { variant: "primary", onClick: onSubmit, disabled: changing, children: changing ? t("password.progress") : t("password.submit") }),
		        /* @__PURE__ */ (0, import_jsx_runtime3.jsx)(Button, { variant: "outline", onClick: onCancel, children: t("dialog.cancel") })
		      ] })
		    ] }) })
		  ] });
		}

		// client/src/session-card.jsx
		var import_jsx_runtime4 = require("react/jsx-runtime");
		function SessionCard({ t, onLogout }) {
		  return /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { style: SIDE_BOX, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime4.jsxs)("div", { style: CARD_HEAD_TIGHT, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Icon, { name: "session", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("span", { style: CARD_TITLE, children: t("session.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Pill, { children: t("session.loggedIn") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("p", { style: DESC_TIGHT, children: t("session.desc") }),
		    /* @__PURE__ */ (0, import_jsx_runtime4.jsx)("div", { style: CARD_FOOT, children: /* @__PURE__ */ (0, import_jsx_runtime4.jsx)(Button, { variant: "dangerOutline", onClick: onLogout, children: t("session.logout") }) })
		  ] });
		}

		// client/src/cookie-secure-card.jsx
		var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		var import_jsx_runtime5 = require("react/jsx-runtime");
		function CookieSecureCard({
		  t,
		  secureState,
		  secureEffective,
		  mode,
		  source,
		  draft,
		  menuOpen,
		  saving,
		  hint,
		  onToggleMenu,
		  onCloseMenu,
		  onSelectMode,
		  onSave,
		  onReset
		}) {
		  return /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { style: CARD, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { style: CARD_HEAD, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Icon, { name: "shield", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { style: CARD_TITLE, children: t("cookie.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Pill, { tone: secureEffective ? "success" : secureState === "auto-http" ? "neutral" : "warn", children: secureEffective ? t("cookie.pill.effective") : secureState === "off" ? t("cookie.pill.off") : t("cookie.pill.ineffective") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { style: DESC, children: t("cookie.desc") }),
		    /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("p", { style: DESC_FLUSH, children: t(`cookie.state.${secureState}`) }),
		    /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("p", { style: { margin: "8px 0 0", fontSize: "12px", lineHeight: "18px", color: T.textTertiary }, children: [
		      t("cookie.configHint", { mode: String(mode) }),
		      " \xB7 ",
		      source === "panel" ? t("cookie.source.panel") : t("cookie.source.deployment")
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)("div", { style: { marginTop: "10px", display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
		        import_dsh_client_ui_primitives.Menu,
		        {
		          open: menuOpen,
		          onClose: onCloseMenu,
		          items: [
		            { id: "auto", label: t("cookie.edit.mode.auto") },
		            { id: "true", label: t("cookie.edit.mode.true") },
		            { id: "false", label: t("cookie.edit.mode.false") }
		          ],
		          selectedId: String(draft ?? mode),
		          onSelect: (id) => {
		            onCloseMenu();
		            onSelectMode(id === "true" ? true : id === "false" ? false : "auto");
		          },
		          align: "start",
		          portal: true,
		          anchor: (
		            // Styled as dsh's own dropdown trigger (its `*_selector`
		            // rule): bg-module-platform fill, radius-md, 36px tall,
		            // 14px label, 12px gap, borderless, and the same 14px
		            // stroke-1 chevron — no rotation on open (dsh does not
		            // rotate it either). The Menu primitive owns everything
		            // else: portal, outside-click, Escape, arrow-key roving.
		            /* @__PURE__ */ (0, import_jsx_runtime5.jsxs)(
		              "button",
		              {
		                type: "button",
		                "aria-haspopup": "menu",
		                "aria-expanded": menuOpen,
		                disabled: saving,
		                onClick: onToggleMenu,
		                onMouseEnter: (e) => {
		                  if (!saving) e.currentTarget.style.background = T.hover;
		                },
		                onMouseLeave: (e) => {
		                  if (!saving) e.currentTarget.style.background = T.bgModule;
		                },
		                style: {
		                  display: "inline-flex",
		                  alignItems: "center",
		                  gap: "12px",
		                  height: "36px",
		                  padding: "0 14px",
		                  borderRadius: T.radiusMd,
		                  background: T.bgModule,
		                  color: T.textPrimary,
		                  border: "none",
		                  fontSize: "14px",
		                  lineHeight: "22px",
		                  fontFamily: "inherit",
		                  cursor: saving ? "not-allowed" : "pointer",
		                  opacity: saving ? 0.5 : 1,
		                  transition: "background .15s ease"
		                },
		                children: [
		                  /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { children: t(`cookie.edit.mode.${String(draft ?? mode)}`) }),
		                  /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(
		                    "svg",
		                    {
		                      width: "14",
		                      height: "14",
		                      viewBox: "0 0 16 16",
		                      fill: "none",
		                      "aria-hidden": "true",
		                      strokeWidth: "1",
		                      style: { flexShrink: 0 },
		                      children: /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("path", { d: "M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6", stroke: "currentColor" })
		                    }
		                  )
		                ]
		              }
		            )
		          )
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Button, { variant: "primary", onClick: onSave, disabled: saving || draft === null || draft === mode, children: saving ? t("cookie.edit.saving") : t("cookie.edit.save") }),
		      source === "panel" && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)(Button, { variant: "outline", onClick: onReset, disabled: saving, children: t("cookie.edit.reset") }),
		      hint !== null && /* @__PURE__ */ (0, import_jsx_runtime5.jsx)("span", { style: {
		        fontSize: "12px",
		        lineHeight: "18px",
		        color: hint.tone === "warn" ? T.danger : T.textSecondary
		      }, children: hint.text })
		    ] })
		  ] });
		}

		// client/src/cookie-name-card.jsx
		var import_jsx_runtime6 = require("react/jsx-runtime");
		function CookieNameCard({
		  t,
		  name,
		  deploymentName,
		  source,
		  draft,
		  saving,
		  hint,
		  onChange,
		  onSave,
		  onReset
		}) {
		  return /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { style: CARD, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { style: CARD_HEAD, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(Icon, { name: "session", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { style: CARD_TITLE, children: t("cookieName.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(Pill, { tone: source === "panel" ? "success" : "neutral", children: source === "panel" ? t("cookieName.source.panelShort") : t("cookieName.source.deploymentShort") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("p", { style: DESC, children: t("cookieName.desc") }),
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("p", { style: { margin: "0 0 10px", fontSize: "12px", lineHeight: "18px", color: T.textTertiary }, children: [
		      t("cookieName.current", { name }),
		      " \xB7 ",
		      source === "panel" ? t("cookieName.source.panel") : t("cookieName.source.deployment", { name: deploymentName })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("label", { htmlFor: "dsh-auth-gateway-cookie-name-input", style: {
		      display: "block",
		      marginBottom: "6px",
		      fontSize: "12px",
		      lineHeight: "18px",
		      fontWeight: 500,
		      color: T.textSecondary
		    }, children: t("cookieName.label") }),
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("div", { style: { maxWidth: "360px" }, children: /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(
		      "input",
		      {
		        id: "dsh-auth-gateway-cookie-name-input",
		        type: "text",
		        value: draft,
		        maxLength: 128,
		        autoComplete: "off",
		        spellCheck: false,
		        disabled: saving,
		        onChange: (event) => onChange(event.target.value),
		        onKeyDown: (event) => {
		          if (event.key === "Enter") onSave();
		        },
		        style: INPUT,
		        ...focusProps
		      }
		    ) }),
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("p", { style: { margin: "6px 0 0", fontSize: "12px", lineHeight: "18px", color: T.textTertiary }, children: t("cookieName.rules") }),
		    /* @__PURE__ */ (0, import_jsx_runtime6.jsxs)("div", { style: { marginTop: "10px", display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(Button, { variant: "primary", onClick: onSave, disabled: saving || draft === name, children: saving ? t("cookieName.saving") : t("cookieName.save") }),
		      source === "panel" && /* @__PURE__ */ (0, import_jsx_runtime6.jsx)(Button, { variant: "outline", onClick: onReset, disabled: saving, children: t("cookieName.reset") }),
		      hint !== null && /* @__PURE__ */ (0, import_jsx_runtime6.jsx)("span", { role: "status", style: { fontSize: "12px", lineHeight: "18px", color: hint.tone === "warn" ? T.danger : T.textSecondary }, children: hint.text })
		    ] })
		  ] });
		}

		// client/src/cookie-name-dialog.jsx
		var import_react = require("react");
		var import_jsx_runtime7 = require("react/jsx-runtime");
		function CookieNameDialog({
		  t,
		  currentName,
		  targetName,
		  reset,
		  saving,
		  hint,
		  onConfirm,
		  onCancel
		}) {
		  const panelRef = (0, import_react.useRef)(null);
		  (0, import_react.useEffect)(() => {
		    const focusables = () => {
		      const panel = panelRef.current;
		      if (panel === null) return [];
		      return [...panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((element) => !element.disabled && element.offsetParent !== null);
		    };
		    const claim = (event) => {
		      event.preventDefault();
		      event.stopImmediatePropagation();
		    };
		    const onKey = (event) => {
		      if (event.key === "Escape") {
		        claim(event);
		        if (!saving) onCancel();
		        return;
		      }
		      if (event.key !== "Tab") return;
		      const panel = panelRef.current;
		      const items = focusables();
		      if (panel === null) return;
		      if (items.length === 0) {
		        claim(event);
		        return;
		      }
		      const first = items[0];
		      const last = items[items.length - 1];
		      const active = document.activeElement;
		      if (!panel.contains(active)) {
		        claim(event);
		        first.focus();
		        return;
		      }
		      if (!event.shiftKey && active === last) {
		        claim(event);
		        first.focus();
		      } else if (event.shiftKey && active === first) {
		        claim(event);
		        last.focus();
		      }
		    };
		    document.addEventListener("keydown", onKey, true);
		    return () => document.removeEventListener("keydown", onKey, true);
		  }, [onCancel, saving]);
		  const titleId = "dsh-auth-gateway-cookie-name-dialog-title";
		  return /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
		    "div",
		    {
		      role: "presentation",
		      style: {
		        position: "fixed",
		        inset: 0,
		        zIndex: 1e3,
		        display: "flex",
		        alignItems: "center",
		        justifyContent: "center",
		        padding: "24px"
		      },
		      onClick: saving ? void 0 : onCancel,
		      children: [
		        /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("div", { style: { position: "absolute", inset: 0, background: T.mask1, backdropFilter: T.maskBlur } }),
		        /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)(
		          "div",
		          {
		            ref: panelRef,
		            role: "dialog",
		            "aria-modal": "true",
		            "aria-labelledby": titleId,
		            style: {
		              position: "relative",
		              boxSizing: "border-box",
		              background: T.bg2,
		              borderRadius: "24px",
		              boxShadow: T.shadow3,
		              border: `1px solid ${T.border}`,
		              width: "min(420px, 100%)",
		              maxHeight: "calc(100vh - 48px)",
		              overflow: "auto"
		            },
		            onClick: (event) => event.stopPropagation(),
		            children: [
		              /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "20px 24px 4px" }, children: [
		                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("h3", { id: titleId, style: { margin: 0, fontSize: "16px", lineHeight: "24px", fontWeight: 500, color: T.textPrimary }, children: reset ? t("cookieName.dialog.resetTitle") : t("cookieName.dialog.title") }),
		                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
		                  Button,
		                  {
		                    variant: "ghost",
		                    onClick: onCancel,
		                    disabled: saving,
		                    style: { height: "28px", width: "28px", padding: 0, borderRadius: "8px" },
		                    children: "\u2715"
		                  }
		                )
		              ] }),
		              /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { style: { padding: "0 24px" }, children: [
		                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("p", { style: { ...DESC, margin: "8px 0 12px" }, children: t("cookieName.dialog.body", { from: currentName, to: targetName }) }),
		                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)("p", { style: {
		                  margin: "0 0 16px",
		                  padding: "10px 12px",
		                  borderRadius: "10px",
		                  background: T.bg1,
		                  border: `1px solid ${T.border}`,
		                  fontSize: "13px",
		                  lineHeight: "20px",
		                  color: T.textSecondary
		                }, children: t("cookieName.dialog.consequence") }),
		                hint !== null && /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(
		                  "p",
		                  {
		                    role: "status",
		                    "aria-live": "polite",
		                    style: {
		                      margin: "0 0 12px",
		                      fontSize: "13px",
		                      lineHeight: "20px",
		                      color: hint.tone === "warn" ? T.danger : T.textSecondary
		                    },
		                    children: hint.text
		                  }
		                )
		              ] }),
		              /* @__PURE__ */ (0, import_jsx_runtime7.jsxs)("div", { style: { display: "flex", justifyContent: "flex-end", gap: "8px", padding: "0 24px 24px", marginTop: "20px" }, children: [
		                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(Button, { variant: "outline", onClick: onCancel, disabled: saving, autoFocus: true, children: t("dialog.cancel") }),
		                /* @__PURE__ */ (0, import_jsx_runtime7.jsx)(Button, { variant: "primary", onClick: onConfirm, disabled: saving, children: saving ? t("cookieName.dialog.saving") : reset ? t("cookieName.dialog.confirmReset") : t("cookieName.dialog.confirm") })
		              ] })
		            ]
		          }
		        )
		      ]
		    }
		  );
		}

		// client/src/session-persistence-card.jsx
		var import_jsx_runtime8 = require("react/jsx-runtime");
		function SessionPersistenceCard({ t, enabled, source, saving, hint, onToggle }) {
		  return /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { style: CARD, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { style: CARD_HEAD, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Icon, { name: "session", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { style: CARD_TITLE, children: t("persist.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Pill, { tone: enabled ? "success" : "neutral", children: enabled ? t("persist.pill.on") : t("persist.pill.off") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { style: DESC, children: t("persist.desc") }),
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { style: CALLOUT, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(Icon, { name: "alert", size: 16, color: T.danger, style: { marginTop: "2px" } }),
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { style: { ...DESC_FLUSH, color: T.textSecondary }, children: t("persist.risk") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("div", { style: { ...META_ROW, marginTop: "10px" }, children: /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { children: source === "panel" ? t("persist.source.panel") : t("persist.source.deployment") }) }),
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("div", { style: DIVIDER }),
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsxs)("div", { style: TOGGLE_ROW, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("span", { style: { fontSize: "13px", lineHeight: "20px", color: T.textPrimary }, children: t("persist.toggle.label") }),
		      /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
		        Switch,
		        {
		          checked: enabled,
		          disabled: saving,
		          onChange: onToggle,
		          label: t("persist.toggle.label")
		        }
		      )
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)("p", { style: { ...DESC_FLUSH, marginTop: "8px", color: T.textTertiary, fontSize: "12px", lineHeight: "18px" }, children: t("persist.toggle.hint") }),
		    hint !== null && // A live region: a save result (or a refusal) must reach a screen
		    // reader, not just the eye — the colour alone carries no meaning.
		    /* @__PURE__ */ (0, import_jsx_runtime8.jsx)(
		      "p",
		      {
		        role: "status",
		        "aria-live": "polite",
		        style: {
		          ...DESC_FLUSH,
		          marginTop: "10px",
		          color: hint.tone === "warn" ? T.danger : T.textSecondary
		        },
		        children: hint.text
		      }
		    )
		  ] });
		}

		// client/src/proxy-trust-card.jsx
		var import_jsx_runtime9 = require("react/jsx-runtime");
		function RuleChip({ rule }) {
		  return /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { style: {
		    display: "inline-flex",
		    alignItems: "center",
		    height: "22px",
		    padding: "0 8px",
		    borderRadius: "6px",
		    background: T.hover,
		    color: T.textPrimary,
		    fontSize: "12px",
		    lineHeight: "18px",
		    fontFamily: "ui-monospace, monospace"
		  }, children: rule });
		}
		function ProxyTrustCard({
		  t,
		  rules,
		  source,
		  peer,
		  header,
		  draft,
		  password,
		  saving,
		  hint,
		  onDraftChange,
		  onPasswordChange,
		  onAddPeer,
		  onSave,
		  onReset
		}) {
		  const dirty = draft !== rules.join("\n");
		  return /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { style: CARD, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { style: CARD_HEAD, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Icon, { name: "shield", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { style: CARD_TITLE, children: t("proxy.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Pill, { tone: rules.length > 0 ? "success" : "neutral", children: rules.length > 0 ? t("proxy.pill.on") : t("proxy.pill.off") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { style: DESC, children: t("proxy.desc") }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { style: { ...DESC_FLUSH, marginBottom: "10px", color: T.textSecondary, fontSize: "12px", lineHeight: "18px" }, children: t("proxy.header", { header }) }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { style: CALLOUT, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Icon, { name: "alert", size: 16, color: T.danger, style: { marginTop: "2px" } }),
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("p", { style: { ...DESC_FLUSH, color: T.textSecondary }, children: t("proxy.risk") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { style: { ...META_ROW, marginTop: "10px" }, children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { children: source === "panel" ? t("proxy.source.panel") : t("proxy.source.deployment") }) }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }, children: rules.length === 0 ? /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { style: { fontSize: "12px", lineHeight: "18px", color: T.textTertiary }, children: t("proxy.rules.none") }) : rules.map((rule) => /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(RuleChip, { rule }, rule)) }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { style: DIVIDER }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { style: FIELD_LABEL, children: t("proxy.rules.label") }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
		      "textarea",
		      {
		        value: draft,
		        disabled: saving,
		        rows: 3,
		        spellCheck: false,
		        "aria-label": t("proxy.rules.label"),
		        placeholder: t("proxy.rules.placeholder"),
		        onChange: (e) => onDraftChange(e.currentTarget.value),
		        style: {
		          ...INPUT,
		          height: "auto",
		          minHeight: "66px",
		          padding: "8px 12px",
		          resize: "vertical",
		          fontFamily: "ui-monospace, monospace",
		          fontSize: "12px",
		          lineHeight: "18px"
		        },
		        ...focusProps
		      }
		    ),
		    peer !== null && /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { style: { ...ROW, marginTop: "8px", alignItems: "center", flexWrap: "wrap" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("span", { style: { fontSize: "12px", lineHeight: "18px", color: T.textSecondary }, children: t("proxy.peer", { peer }) }),
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Button, { variant: "outline", disabled: saving, onClick: onAddPeer, children: t("proxy.peer.add") })
		    ] }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)("div", { style: { ...ROW, marginTop: "10px" }, children: /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
		      "input",
		      {
		        type: "password",
		        value: password,
		        disabled: saving,
		        autoComplete: "current-password",
		        "aria-label": t("proxy.confirm.label"),
		        placeholder: t("proxy.confirm.placeholder"),
		        onChange: (e) => onPasswordChange(e.currentTarget.value),
		        style: INPUT,
		        ...focusProps
		      }
		    ) }),
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsxs)("div", { style: { ...ROW, marginTop: "10px" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(Button, { disabled: saving || password.length === 0 || !dirty, onClick: onSave, children: saving ? t("proxy.confirm.saving") : t("proxy.save") }),
		      /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
		        Button,
		        {
		          variant: "outline",
		          disabled: saving || source !== "panel" || password.length === 0,
		          onClick: onReset,
		          children: t("proxy.reset")
		        }
		      )
		    ] }),
		    hint !== null && // A live region: a save result (or a refusal) must reach a screen
		    // reader, not just the eye — the colour alone carries no meaning.
		    /* @__PURE__ */ (0, import_jsx_runtime9.jsx)(
		      "p",
		      {
		        role: "status",
		        "aria-live": "polite",
		        style: {
		          ...DESC_FLUSH,
		          marginTop: "10px",
		          color: hint.tone === "warn" ? T.danger : T.textSecondary
		        },
		        children: hint.text
		      }
		    )
		  ] });
		}

		// client/src/session-persistence-dialog.jsx
		var import_react2 = require("react");
		var import_jsx_runtime10 = require("react/jsx-runtime");
		function SessionPersistenceDialog({
		  t,
		  target,
		  password,
		  saving,
		  hint,
		  onPasswordChange,
		  onConfirm,
		  onCancel
		}) {
		  const panelRef = (0, import_react2.useRef)(null);
		  (0, import_react2.useEffect)(() => {
		    const focusables = () => {
		      const panel = panelRef.current;
		      if (panel === null) return [];
		      return [...panel.querySelectorAll('button, input, [href], select, textarea, [tabindex]:not([tabindex="-1"])')].filter((element) => !element.disabled && element.offsetParent !== null);
		    };
		    const claim = (event) => {
		      event.preventDefault();
		      event.stopImmediatePropagation();
		    };
		    const onKey = (event) => {
		      if (event.key === "Escape") {
		        claim(event);
		        if (!saving) onCancel();
		        return;
		      }
		      if (event.key !== "Tab") return;
		      const panel = panelRef.current;
		      const items = focusables();
		      if (panel === null || items.length === 0) return;
		      const first = items[0];
		      const last = items[items.length - 1];
		      const active = document.activeElement;
		      if (!panel.contains(active)) {
		        claim(event);
		        first.focus();
		        return;
		      }
		      if (!event.shiftKey && active === last) {
		        claim(event);
		        first.focus();
		      } else if (event.shiftKey && active === first) {
		        claim(event);
		        last.focus();
		      }
		    };
		    document.addEventListener("keydown", onKey, true);
		    return () => document.removeEventListener("keydown", onKey, true);
		  }, [onCancel, saving]);
		  const titleId = "dsh-auth-gateway-persist-dialog-title";
		  return /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
		    "div",
		    {
		      role: "presentation",
		      style: {
		        position: "fixed",
		        inset: 0,
		        zIndex: 1e3,
		        display: "flex",
		        alignItems: "center",
		        justifyContent: "center",
		        padding: "24px"
		      },
		      onClick: saving ? void 0 : onCancel,
		      children: [
		        /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("div", { style: { position: "absolute", inset: 0, background: T.mask1, backdropFilter: T.maskBlur } }),
		        /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)(
		          "div",
		          {
		            ref: panelRef,
		            role: "dialog",
		            "aria-modal": "true",
		            "aria-labelledby": titleId,
		            style: {
		              position: "relative",
		              boxSizing: "border-box",
		              background: T.bg2,
		              borderRadius: "24px",
		              boxShadow: T.shadow3,
		              border: `1px solid ${T.border}`,
		              width: "min(420px, 100%)",
		              maxHeight: "calc(100vh - 48px)",
		              overflow: "auto"
		            },
		            onClick: (event) => event.stopPropagation(),
		            children: [
		              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "20px 24px 4px" }, children: [
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("h3", { id: titleId, style: { margin: 0, fontSize: "16px", lineHeight: "24px", fontWeight: 500, color: T.textPrimary }, children: target ? t("persist.dialog.onTitle") : t("persist.dialog.offTitle") }),
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
		                  Button,
		                  {
		                    variant: "ghost",
		                    onClick: onCancel,
		                    disabled: saving,
		                    style: { height: "28px", width: "28px", padding: 0, borderRadius: "8px" },
		                    children: "\u2715"
		                  }
		                )
		              ] }),
		              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { style: { padding: "0 24px" }, children: [
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("p", { style: { ...DESC, margin: "8px 0 16px" }, children: target ? t("persist.dialog.onBody") : t("persist.dialog.offBody") }),
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)("label", { htmlFor: "dsh-auth-gateway-persist-dialog-password", style: FIELD_LABEL, children: t("persist.confirm.label") }),
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
		                  "input",
		                  {
		                    id: "dsh-auth-gateway-persist-dialog-password",
		                    type: "password",
		                    placeholder: t("persist.confirm.placeholder"),
		                    value: password,
		                    onChange: (event) => onPasswordChange(event.target.value),
		                    style: INPUT,
		                    autoFocus: true,
		                    disabled: saving,
		                    ...focusProps,
		                    onKeyDown: (event) => {
		                      if (event.key === "Enter" && !saving && password.length > 0) onConfirm();
		                    }
		                  }
		                ),
		                hint !== null && /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(
		                  "p",
		                  {
		                    role: "status",
		                    "aria-live": "polite",
		                    style: {
		                      margin: "10px 0 0",
		                      fontSize: "13px",
		                      lineHeight: "20px",
		                      color: hint.tone === "warn" ? T.danger : T.textSecondary
		                    },
		                    children: hint.text
		                  }
		                )
		              ] }),
		              /* @__PURE__ */ (0, import_jsx_runtime10.jsxs)("div", { style: { display: "flex", justifyContent: "flex-end", gap: "8px", padding: "0 24px 24px", marginTop: "20px" }, children: [
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Button, { variant: "outline", onClick: onCancel, disabled: saving, children: t("dialog.cancel") }),
		                /* @__PURE__ */ (0, import_jsx_runtime10.jsx)(Button, { variant: "primary", onClick: onConfirm, disabled: saving || password.length === 0, children: saving ? t("persist.confirm.saving") : target ? t("persist.dialog.confirmOn") : t("persist.dialog.confirmOff") })
		              ] })
		            ]
		          }
		        )
		      ]
		    }
		  );
		}

		// client/src/about-card.jsx
		var import_jsx_runtime11 = require("react/jsx-runtime");
		function AboutCard({ t, versionInfo, notice, checkingUpdate, onCheck }) {
		  return /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { style: CARD, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { style: CARD_HEAD, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(Icon, { name: "info", size: 16, color: T.textSecondary }),
		      /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { style: CARD_TITLE, children: t("about.title") })
		    ] }),
		    versionInfo === null ? /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { style: DESC_FLUSH, children: t("about.checking") }) : /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)(import_jsx_runtime11.Fragment, { children: [
		      /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px 20px", fontSize: "13px", lineHeight: "20px" }, children: [
		        /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("span", { style: { color: T.textSecondary }, children: [
		          t("about.version"),
		          " ",
		          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("span", { style: { color: T.textPrimary, fontFamily: T.fontCode }, children: versionInfo.version === "" ? t("about.unknown") : "v" + versionInfo.version })
		        ] }),
		        versionInfo.repository !== "" && /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("span", { style: { color: T.textSecondary }, children: [
		          t("about.repository"),
		          " ",
		          /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(
		            "a",
		            {
		              href: versionInfo.repository,
		              target: "_blank",
		              rel: "noopener noreferrer",
		              style: { color: T.brand, textDecoration: "none" },
		              children: t("about.repositoryLink")
		            }
		          )
		        ] })
		      ] }),
		      /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { style: { marginTop: "12px", display: "flex", alignItems: "center", flexWrap: "wrap", gap: "12px" }, children: [
		        /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(Button, { variant: "outline", onClick: onCheck, disabled: checkingUpdate, children: checkingUpdate ? t("about.checking") : t("about.check") }),
		        !checkingUpdate && notice !== null && (notice.tone === "banner" ? /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)("div", { style: {
		          padding: "10px 14px",
		          borderRadius: "10px",
		          fontSize: "13px",
		          lineHeight: "20px",
		          background: T.successBg,
		          color: T.success
		        }, children: [
		          notice.text,
		          notice.href !== "" && /* @__PURE__ */ (0, import_jsx_runtime11.jsxs)(import_jsx_runtime11.Fragment, { children: [
		            " ",
		            /* @__PURE__ */ (0, import_jsx_runtime11.jsx)(
		              "a",
		              {
		                href: notice.href,
		                target: "_blank",
		                rel: "noopener noreferrer",
		                style: { color: T.success, textDecoration: "underline" },
		                children: t("about.releaseNotes")
		              }
		            )
		          ] })
		        ] }) : /* @__PURE__ */ (0, import_jsx_runtime11.jsx)("p", { style: DESC_FLUSH, children: notice.text }))
		      ] })
		    ] })
		  ] });
		}

		// client/src/otp-setup-dialog.jsx
		var import_jsx_runtime12 = require("react/jsx-runtime");
		function OtpSetupDialog({
		  t,
		  digits,
		  qrData,
		  otpCode,
		  setupDone,
		  backupCodes,
		  status,
		  verifyingOtp,
		  onClose,
		  onCodeChange,
		  onVerify,
		  onDone
		}) {
		  return /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: {
		    position: "fixed",
		    inset: 0,
		    zIndex: 1e3,
		    display: "flex",
		    alignItems: "center",
		    justifyContent: "center",
		    padding: "24px"
		    // After a successful setup the dialog holds the one-time backup
		    // codes; the mask must not dismiss it (see the container's close handler).
		  }, onClick: setupDone ? void 0 : onClose, children: [
		    /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: { position: "absolute", inset: 0, background: T.mask1, backdropFilter: T.maskBlur } }),
		    /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: {
		      position: "relative",
		      boxSizing: "border-box",
		      background: T.bg2,
		      borderRadius: "24px",
		      boxShadow: T.shadow3,
		      border: `1px solid ${T.border}`,
		      width: "min(400px, 100%)",
		      maxHeight: "calc(100vh - 48px)",
		      overflow: "auto"
		    }, onClick: (e) => e.stopPropagation(), children: [
		      /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", padding: "20px 24px 4px" }, children: [
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("h3", { style: { margin: 0, fontSize: "16px", lineHeight: "24px", fontWeight: 500, color: T.textPrimary }, children: t("dialog.title") }),
		        !setupDone && /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(Button, { variant: "ghost", onClick: onClose, style: { height: "28px", width: "28px", padding: 0, borderRadius: "8px" }, children: "\u2715" })
		      ] }),
		      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: { padding: "0 24px" }, children: setupDone ? /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(import_jsx_runtime12.Fragment, { children: [
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: {
		          margin: "8px 0 16px",
		          padding: "10px 12px",
		          borderRadius: "10px",
		          fontSize: "13px",
		          lineHeight: "20px",
		          color: T.success,
		          background: T.successBg,
		          border: `1px solid ${T.border}`
		        }, children: [
		          t("status.otpEnabled"),
		          " \u2014 ",
		          t("dialog.enabledDesc")
		        ] }),
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: BLOCK_16, children: [
		          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: FIELD_LABEL, children: t("dialog.backupCodesTitle") }),
		          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: {
		            padding: "8px 12px",
		            background: T.bg1,
		            border: `1px solid ${T.border}`,
		            borderRadius: "8px",
		            fontFamily: T.fontCode,
		            fontSize: "13px",
		            lineHeight: "22px",
		            color: T.textPrimary
		          }, children: backupCodes.join("\n") })
		        ] })
		      ] }) : /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(import_jsx_runtime12.Fragment, { children: [
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("p", { style: { margin: "8px 0 16px", fontSize: "13px", lineHeight: "20px", color: T.textSecondary }, children: t("dialog.desc") }),
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: { textAlign: "center", margin: "16px 0" }, children: /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("img", { src: qrData.svgUrl, alt: "OTP QR Code", style: { border: `1px solid ${T.border}`, borderRadius: "8px", width: "200px", height: "200px" } }) }),
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: BLOCK_16, children: [
		          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: FIELD_LABEL, children: t("dialog.secret") }),
		          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: {
		            padding: "8px 12px",
		            background: T.bg1,
		            border: `1px solid ${T.border}`,
		            borderRadius: "8px",
		            fontFamily: T.fontCode,
		            fontSize: "13px",
		            lineHeight: "20px",
		            color: T.textPrimary,
		            wordBreak: "break-all"
		          }, children: qrData.secret })
		        ] }),
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)("div", { style: BLOCK_16, children: [
		          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: FIELD_LABEL, children: t("dialog.code") }),
		          /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(
		            "input",
		            {
		              type: "text",
		              placeholder: t("dialog.codePlaceholder", { digits }),
		              maxLength: digits,
		              value: otpCode,
		              onChange: (e) => onCodeChange(e.target.value.replace(/\D/g, "")),
		              style: { ...INPUT, width: "140px", textAlign: "center", letterSpacing: "6px", fontFamily: T.fontCode },
		              ...focusProps,
		              onKeyDown: (e) => {
		                if (e.key === "Enter") onVerify();
		              }
		            }
		          )
		        ] }),
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(StatusBanner, { status, compact: true })
		      ] }) }),
		      /* @__PURE__ */ (0, import_jsx_runtime12.jsx)("div", { style: { display: "flex", justifyContent: "flex-end", gap: "8px", padding: "0 24px 24px", marginTop: "20px" }, children: setupDone ? /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(Button, { variant: "primary", onClick: onDone, children: t("dialog.doneBtn") }) : /* @__PURE__ */ (0, import_jsx_runtime12.jsxs)(import_jsx_runtime12.Fragment, { children: [
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(Button, { variant: "outline", onClick: onClose, children: t("dialog.cancel") }),
		        /* @__PURE__ */ (0, import_jsx_runtime12.jsx)(Button, { variant: "primary", onClick: onVerify, disabled: verifyingOtp, children: verifyingOtp ? t("dialog.verifying") : t("dialog.verify") })
		      ] }) })
		    ] })
		  ] });
		}

		// client/src/section-icon.jsx
		var import_jsx_runtime13 = require("react/jsx-runtime");
		function SectionIcon({ size = 16, active = false }) {
		  return /* @__PURE__ */ (0, import_jsx_runtime13.jsx)(
		    Icon,
		    {
		      name: "lock",
		      size,
		      style: { opacity: active ? 1 : 0.75 }
		    }
		  );
		}

		// client/src/index.jsx
		var import_jsx_runtime14 = require("react/jsx-runtime");
		var COOKIE_SECURE_FAILURE_CODES = {
		  "invalid-mode": "invalid-mode",
		  "force-secure-requires-tls": "force-secure-requires-tls",
		  "storage-unavailable": "storage-unavailable",
		  "storage-failed": "storage-failed"
		};
		var COOKIE_NAME_FAILURE_CODES = {
		  "invalid-cookie-name": "invalid-cookie-name",
		  "change-in-progress": "change-in-progress",
		  "rate-limited": "rate-limited",
		  "storage-unavailable": "storage-unavailable",
		  "storage-failed": "storage-failed",
		  "unauthenticated": "unauthenticated",
		  "otp-required": "otp-required",
		  "onboarding-required": "onboarding-required",
		  "session-revoke-failed": "session-revoke-failed",
		  "epoch-unavailable": "epoch-unavailable"
		};
		var PERSIST_FAILURE_CODES = {
		  "bad-payload": "bad-payload",
		  "invalid-password": "invalid-password",
		  "rate-limited": "rate-limited",
		  "too-many-attempts": "too-many-attempts",
		  "storage-unavailable": "storage-unavailable",
		  "storage-failed": "storage-failed",
		  "onboarding-required": "onboarding"
		};
		var PROXY_FAILURE_CODES = {
		  "bad-payload": "bad-payload",
		  "invalid-rule": "invalid-rule",
		  "invalid-password": "invalid-password",
		  "rate-limited": "rate-limited",
		  "too-many-attempts": "too-many-attempts",
		  "storage-unavailable": "storage-unavailable",
		  "storage-failed": "storage-failed",
		  "onboarding-required": "onboarding",
		  // Session-lifecycle refusals: without these the panel would report a
		  // generic "network error" for an expired session or an unverified 2FA.
		  "unauthenticated": "sessionExpired",
		  "otp-required": "otpRequired",
		  "change-in-progress": "change-in-progress"
		};
		function UserSettingsPanel({ api, t }) {
		  const [otpEnabled, setOtpEnabled] = (0, import_react3.useState)(false);
		  const [digits, setDigits] = (0, import_react3.useState)(6);
		  const [loading, setLoading] = (0, import_react3.useState)(true);
		  const [status, setStatus] = (0, import_react3.useState)(null);
		  const [showQRModal, setShowQRModal] = (0, import_react3.useState)(false);
		  const [qrData, setQrData] = (0, import_react3.useState)(null);
		  const [cookieSecure, setCookieSecure] = (0, import_react3.useState)("auto");
		  const [cookieSecureSource, setCookieSecureSource] = (0, import_react3.useState)("deployment");
		  const [cookieSecureDraft, setCookieSecureDraft] = (0, import_react3.useState)(null);
		  const [cookieMenuOpen, setCookieMenuOpen] = (0, import_react3.useState)(false);
		  const [savingCookieSecure, setSavingCookieSecure] = (0, import_react3.useState)(false);
		  const [cookieSecureHint, setCookieSecureHint] = (0, import_react3.useState)(null);
		  const [cookieName, setCookieName] = (0, import_react3.useState)("dsh_auth");
		  const [cookieNameSource, setCookieNameSource] = (0, import_react3.useState)("deployment");
		  const [cookieNameDeployment, setCookieNameDeployment] = (0, import_react3.useState)("dsh_auth");
		  const [cookieNameDraft, setCookieNameDraft] = (0, import_react3.useState)("dsh_auth");
		  const [cookieNameDialog, setCookieNameDialog] = (0, import_react3.useState)(null);
		  const [savingCookieName, setSavingCookieName] = (0, import_react3.useState)(false);
		  const [cookieNameHint, setCookieNameHint] = (0, import_react3.useState)(null);
		  const [requestSecure, setRequestSecure] = (0, import_react3.useState)(false);
		  const [persistEnabled, setPersistEnabled] = (0, import_react3.useState)(false);
		  const [persistSource, setPersistSource] = (0, import_react3.useState)("deployment");
		  const [persistTarget, setPersistTarget] = (0, import_react3.useState)(null);
		  const [persistPassword, setPersistPassword] = (0, import_react3.useState)("");
		  const [persistSaving, setPersistSaving] = (0, import_react3.useState)(false);
		  const [persistHint, setPersistHint] = (0, import_react3.useState)(null);
		  const [proxyRules, setProxyRules] = (0, import_react3.useState)([]);
		  const [proxySource, setProxySource] = (0, import_react3.useState)("deployment");
		  const [proxyPeer, setProxyPeer] = (0, import_react3.useState)(null);
		  const [proxyHeader, setProxyHeader] = (0, import_react3.useState)("x-forwarded-for");
		  const [proxyDraft, setProxyDraft] = (0, import_react3.useState)("");
		  const [proxyPassword, setProxyPassword] = (0, import_react3.useState)("");
		  const [proxySaving, setProxySaving] = (0, import_react3.useState)(false);
		  const [proxyHint, setProxyHint] = (0, import_react3.useState)(null);
		  const [signOutFailed, setSignOutFailed] = (0, import_react3.useState)(false);
		  const normalizeMode = (v) => v === true || v === false ? v : "auto";
		  const [isHttps] = (0, import_react3.useState)(() => typeof window !== "undefined" && window.location.protocol === "https:");
		  const [setupDone, setSetupDone] = (0, import_react3.useState)(false);
		  const [backupCodes, setBackupCodes] = (0, import_react3.useState)([]);
		  const [showChangePassword, setShowChangePassword] = (0, import_react3.useState)(false);
		  const [oldPassword, setOldPassword] = (0, import_react3.useState)("");
		  const [newPassword, setNewPassword] = (0, import_react3.useState)("");
		  const [confirmPassword, setConfirmPassword] = (0, import_react3.useState)("");
		  const [changingPassword, setChangingPassword] = (0, import_react3.useState)(false);
		  const [enablingOtp, setEnablingOtp] = (0, import_react3.useState)(false);
		  const [otpCode, setOtpCode] = (0, import_react3.useState)("");
		  const [verifyingOtp, setVerifyingOtp] = (0, import_react3.useState)(false);
		  const [showDisableOtp, setShowDisableOtp] = (0, import_react3.useState)(false);
		  const [disableOtpCode, setDisableOtpCode] = (0, import_react3.useState)("");
		  const [disablingOtp, setDisablingOtp] = (0, import_react3.useState)(false);
		  const [versionInfo, setVersionInfo] = (0, import_react3.useState)(null);
		  const [checkingUpdate, setCheckingUpdate] = (0, import_react3.useState)(false);
		  (0, import_react3.useEffect)(() => {
		    loadSettings();
		    loadVersion();
		  }, []);
		  async function loadVersion() {
		    try {
		      const data = await api.getVersion();
		      setVersionInfo(readVersion(data?.ok ? data : null));
		    } catch {
		      setVersionInfo(readVersion(null));
		    }
		  }
		  async function checkForUpdates() {
		    setCheckingUpdate(true);
		    try {
		      const data = await api.checkForUpdates();
		      setVersionInfo((prev) => afterCheckAttempt(prev, data?.ok ? { data } : { error: "unauthenticated" }));
		    } catch (err) {
		      setVersionInfo((prev) => afterCheckAttempt(prev, { error: err?.message || "network" }));
		    } finally {
		      setCheckingUpdate(false);
		    }
		  }
		  async function saveCookieSecure() {
		    if (cookieSecureDraft === true && !requestSecure) {
		      setCookieSecureHint({ tone: "warn", text: t("cookie.save.warn.force-on-http") });
		      return;
		    }
		    setSavingCookieSecure(true);
		    setCookieSecureHint(null);
		    try {
		      const data = await api.setCookieSecure(cookieSecureDraft);
		      if (data?.ok === true) {
		        const mode = normalizeMode(data.cookieSecure);
		        setCookieSecure(mode);
		        setCookieSecureSource(data.cookieSecureSource === "panel" ? "panel" : "deployment");
		        setCookieSecureDraft(null);
		        const hasLeftover = (mode === false || mode === "auto" && !isHttps) && !requestSecure;
		        const hint = hasLeftover ? t("cookie.save.note.secure-leftover") : "";
		        setCookieSecureHint({
		          tone: "success",
		          text: hasLeftover ? t("cookie.edit.saved.with-hint", { hint }) : t("cookie.edit.saved")
		        });
		      } else {
		        const code = COOKIE_SECURE_FAILURE_CODES[data?.error] ?? "network";
		        setCookieSecureHint({ tone: "warn", text: t(`cookie.edit.failed.${code}`) });
		      }
		    } catch {
		      setCookieSecureHint({ tone: "warn", text: t("cookie.edit.failed.network") });
		    } finally {
		      setSavingCookieSecure(false);
		    }
		  }
		  async function resetCookieSecure() {
		    setSavingCookieSecure(true);
		    setCookieSecureHint(null);
		    try {
		      const data = await api.resetCookieSecure();
		      if (data?.ok === true) {
		        const mode = normalizeMode(data.cookieSecure);
		        setCookieSecure(mode);
		        setCookieSecureSource(data.cookieSecureSource === "panel" ? "panel" : "deployment");
		        setCookieSecureDraft(null);
		        const hasLeftover = (mode === false || mode === "auto" && !isHttps) && !requestSecure;
		        const hint = hasLeftover ? t("cookie.save.note.secure-leftover") : "";
		        setCookieSecureHint({
		          tone: "success",
		          text: hasLeftover ? t("cookie.edit.restored.with-hint", { hint }) : t("cookie.edit.restored")
		        });
		      } else {
		        setCookieSecureHint({ tone: "warn", text: t("cookie.edit.failed.network") });
		      }
		    } catch {
		      setCookieSecureHint({ tone: "warn", text: t("cookie.edit.failed.network") });
		    } finally {
		      setSavingCookieSecure(false);
		    }
		  }
		  async function submitCookieNameChange(targetName, reset) {
		    if (savingCookieName) return;
		    setSavingCookieName(true);
		    setCookieNameHint(null);
		    try {
		      const data = reset ? await api.resetCookieName() : await api.setCookieName(targetName);
		      if (data?.ok === true) {
		        const name = typeof data.cookieName === "string" ? data.cookieName : targetName;
		        setCookieName(name);
		        setCookieNameSource(data.cookieNameSource === "panel" ? "panel" : "deployment");
		        if (typeof data.cookieNameDeployment === "string") setCookieNameDeployment(data.cookieNameDeployment);
		        setCookieNameDraft(name);
		        setCookieNameDialog(null);
		        setCookieNameHint(null);
		        if (data.changed === true) {
		          setStatus({ type: "success", message: t("cookieName.status.relogin") });
		          setTimeout(() => {
		            location.href = BASE + "/login";
		          }, 1500);
		        } else {
		          setCookieNameHint({ tone: "success", text: reset ? t("cookieName.restored") : t("cookieName.saved") });
		        }
		      } else if (data?.error === "session-revoke-failed") {
		        if (typeof data.cookieName === "string") {
		          setCookieName(data.cookieName);
		          setCookieNameDraft(data.cookieName);
		        }
		        setCookieNameSource(data.cookieNameSource === "panel" ? "panel" : "deployment");
		        if (typeof data.cookieNameDeployment === "string") setCookieNameDeployment(data.cookieNameDeployment);
		        setCookieNameDialog(null);
		        setStatus({ type: "error", message: t("cookieName.failed.session-revoke-failed") });
		        setTimeout(() => {
		          location.href = BASE + "/login";
		        }, 2e3);
		      } else {
		        const code = COOKIE_NAME_FAILURE_CODES[data?.error] ?? "network";
		        setCookieNameHint({ tone: "warn", text: t(`cookieName.failed.${code}`) });
		      }
		    } catch {
		      setCookieNameHint({ tone: "warn", text: t("cookieName.failed.network") });
		    } finally {
		      setSavingCookieName(false);
		    }
		  }
		  function requestCookieNameChange(reset = false) {
		    const action = cookieNameChangeAction({
		      reset,
		      saving: savingCookieName,
		      source: cookieNameSource,
		      current: cookieName,
		      deployment: cookieNameDeployment,
		      draft: cookieNameDraft
		    });
		    if (action.kind === "ignore") return;
		    if (action.kind === "invalid") {
		      setCookieNameHint({ tone: "warn", text: t("cookieName.failed.invalid-cookie-name") });
		      return;
		    }
		    if (action.kind === "submit") {
		      void submitCookieNameChange(action.name, true);
		      return;
		    }
		    setCookieNameHint(null);
		    setCookieNameDialog({ name: action.name, reset: action.reset });
		  }
		  function confirmCookieNameChange() {
		    if (savingCookieName || cookieNameDialog === null) return;
		    void submitCookieNameChange(cookieNameDialog.name, cookieNameDialog.reset);
		  }
		  function cancelCookieNameChange() {
		    if (savingCookieName) return;
		    setCookieNameDialog(null);
		    setCookieNameHint(null);
		  }
		  async function loadSettings() {
		    try {
		      const data = await api.getSettings();
		      if (data.ok) {
		        const cfg = data.config?.["dsh-auth-gateway"] || {};
		        setOtpEnabled(cfg.otpEnabled || false);
		        setDigits(cfg.otpDigits || 6);
		        const mode = normalizeMode(cfg.cookieSecure);
		        setCookieSecure(mode);
		        setCookieSecureSource(cfg.cookieSecureSource === "panel" ? "panel" : "deployment");
		        setRequestSecure(data.requestSecure === void 0 ? isHttps : data.requestSecure === true);
		        setCookieSecureDraft(null);
		        const name = typeof cfg.cookieName === "string" ? cfg.cookieName : "dsh_auth";
		        setCookieName(name);
		        setCookieNameSource(cfg.cookieNameSource === "panel" ? "panel" : "deployment");
		        setCookieNameDeployment(typeof cfg.cookieNameDeployment === "string" ? cfg.cookieNameDeployment : "dsh_auth");
		        setCookieNameDraft(name);
		        setCookieNameDialog(null);
		        setCookieNameHint(null);
		        setPersistEnabled(cfg.sessionPersistence === true);
		        setPersistSource(cfg.sessionPersistenceSource === "panel" ? "panel" : "deployment");
		        setPersistTarget(null);
		        setPersistPassword("");
		        setPersistHint(null);
		        const proxyList = Array.isArray(cfg.trustedProxies) ? cfg.trustedProxies.filter((rule) => typeof rule === "string") : [];
		        setProxyRules(proxyList);
		        setProxySource(cfg.trustedProxiesSource === "panel" ? "panel" : "deployment");
		        setProxyPeer(typeof cfg.trustedProxiesPeer === "string" ? cfg.trustedProxiesPeer : null);
		        setProxyHeader(cfg.trustedProxyHeader === "x-real-ip" ? "x-real-ip" : "x-forwarded-for");
		        setProxyDraft(proxyList.join("\n"));
		        setProxyPassword("");
		        setProxyHint(null);
		      } else {
		        setStatus({
		          type: "error",
		          message: data?.error === "unauthenticated" ? t("error.sessionExpired") : t("error.loadSettings", { message: data?.error || t("error.unknown") })
		        });
		      }
		    } catch (err) {
		      setStatus({ type: "error", message: t("error.loadSettings", { message: err.message }) });
		    } finally {
		      setLoading(false);
		    }
		  }
		  function togglePersistence(target) {
		    if (persistSaving) return;
		    setPersistHint(null);
		    setPersistPassword("");
		    setPersistTarget(target === persistEnabled ? null : target);
		  }
		  function cancelPersistence() {
		    if (persistSaving) return;
		    setPersistTarget(null);
		    setPersistPassword("");
		    setPersistHint(null);
		  }
		  async function confirmPersistence() {
		    if (persistSaving || persistTarget === null || persistPassword.length === 0) return;
		    setPersistSaving(true);
		    setPersistHint(null);
		    try {
		      const data = await api.setSessionPersistence(persistTarget, persistPassword);
		      if (data?.ok === true) {
		        setPersistEnabled(data.sessionPersistence === true);
		        setPersistSource(data.sessionPersistenceSource === "panel" ? "panel" : "deployment");
		        setPersistTarget(null);
		        setPersistPassword("");
		        const on = data.sessionPersistence === true;
		        const degraded = data.durable === false;
		        const key = degraded ? on ? "persist.saved.degraded.on" : "persist.saved.degraded.off" : on ? "persist.saved.on" : "persist.saved.off";
		        setPersistHint({ tone: degraded ? "warn" : "success", text: t(key) });
		      } else {
		        const code = PERSIST_FAILURE_CODES[data?.error] ?? "network";
		        setPersistHint({ tone: "warn", text: t(`persist.failed.${code}`) });
		      }
		    } catch {
		      setPersistHint({ tone: "warn", text: t("persist.failed.network") });
		    } finally {
		      setPersistSaving(false);
		    }
		  }
		  function proxyDraftRules() {
		    return proxyDraft.split(/[\n,]/).map((entry) => entry.trim()).filter((entry) => entry !== "");
		  }
		  function addProxyPeer() {
		    if (proxyPeer === null) return;
		    const rules = proxyDraftRules();
		    if (!rules.includes(proxyPeer)) setProxyDraft([...rules, proxyPeer].join("\n"));
		    if (proxyHint !== null) setProxyHint(null);
		  }
		  function adoptProxyTrust(data) {
		    const rules = Array.isArray(data.trustedProxies) ? data.trustedProxies.filter((rule) => typeof rule === "string") : [];
		    const fromPanel = data.trustedProxiesSource === "panel";
		    setProxyRules(rules);
		    setProxySource(fromPanel ? "panel" : "deployment");
		    setProxyDraft(rules.join("\n"));
		    setProxyPassword("");
		    setProxyHint({ tone: "success", text: t(fromPanel ? "proxy.saved" : "proxy.saved.reset") });
		  }
		  async function saveProxyTrust() {
		    if (proxySaving || proxyPassword.length === 0) return;
		    setProxySaving(true);
		    setProxyHint(null);
		    try {
		      const data = await api.setTrustedProxies(proxyDraftRules(), proxyPassword);
		      if (data?.ok === true) adoptProxyTrust(data);
		      else {
		        const code = PROXY_FAILURE_CODES[data?.error] ?? "network";
		        setProxyHint({ tone: "warn", text: t(`proxy.failed.${code}`) });
		      }
		    } catch {
		      setProxyHint({ tone: "warn", text: t("proxy.failed.network") });
		    } finally {
		      setProxySaving(false);
		    }
		  }
		  async function resetProxyTrust() {
		    if (proxySaving || proxyPassword.length === 0) return;
		    setProxySaving(true);
		    setProxyHint(null);
		    try {
		      const data = await api.resetTrustedProxies(proxyPassword);
		      if (data?.ok === true) adoptProxyTrust(data);
		      else {
		        const code = PROXY_FAILURE_CODES[data?.error] ?? "network";
		        setProxyHint({ tone: "warn", text: t(`proxy.failed.${code}`) });
		      }
		    } catch {
		      setProxyHint({ tone: "warn", text: t("proxy.failed.network") });
		    } finally {
		      setProxySaving(false);
		    }
		  }
		  async function enableOTP() {
		    if (enablingOtp) return;
		    setEnablingOtp(true);
		    setStatus(null);
		    try {
		      const data = await api.enableOtp();
		      if (data.ok) {
		        setQrData({ secret: data.secret, uri: data.uri, svgUrl: data.svgUrl });
		        setShowQRModal(true);
		      } else {
		        setStatus({ type: "error", message: t("error.enableOtp", { message: data.error || t("error.unknown") }) });
		      }
		    } catch (err) {
		      setStatus({ type: "error", message: t("error.enableOtp", { message: err.message }) });
		    } finally {
		      setEnablingOtp(false);
		    }
		  }
		  async function disableOTP() {
		    if (disablingOtp) return;
		    setStatus(null);
		    const code = disableOtpCode.trim();
		    if (!code) {
		      setStatus({ type: "error", message: t("error.otpCodeMissing") });
		      return;
		    }
		    const isDigits = new RegExp("^\\d{" + digits + "}$").test(code);
		    const body = isDigits ? { otp: code } : { backupCode: code };
		    setDisablingOtp(true);
		    try {
		      const data = await api.disableOtp(body);
		      if (data.ok) {
		        setOtpEnabled(false);
		        setShowDisableOtp(false);
		        setDisableOtpCode("");
		        if (data.sessionRevoked === true) {
		          setStatus({ type: "success", message: t("status.otpDisabledSignIn") });
		          setTimeout(() => {
		            location.href = BASE + "/login";
		          }, 1500);
		          return;
		        }
		        setStatus({ type: "success", message: t("status.otpDisabled") });
		      } else {
		        const message = data.error === "invalid-otp" ? t("error.disableOtpInvalid") : data.error === "otp-disable-failed" ? t("error.disableOtpStorage") : t("error.disableOtp", { message: data.error || t("error.unknown") });
		        setStatus({ type: "error", message });
		      }
		    } catch (err) {
		      setStatus({ type: "error", message: t("error.disableOtp", { message: err.message }) });
		    } finally {
		      setDisablingOtp(false);
		    }
		  }
		  function closeQRModal() {
		    if (setupDone) return;
		    setShowQRModal(false);
		    setQrData(null);
		    setOtpCode("");
		    setVerifyingOtp(false);
		    setSetupDone(false);
		    setBackupCodes([]);
		    setStatus(null);
		  }
		  async function verifyOTPSetup() {
		    if (otpCode.length !== digits) {
		      setStatus({ type: "error", message: t("error.otpCodeLength", { digits }) });
		      return;
		    }
		    setVerifyingOtp(true);
		    setStatus(null);
		    try {
		      const data = await api.verifyOtpSetup(otpCode);
		      if (data.ok) {
		        setOtpEnabled(true);
		        setBackupCodes(data.backupCodes || []);
		        setSetupDone(true);
		        setOtpCode("");
		      } else {
		        setStatus({ type: "error", message: t("error.verifyOtp", { message: data.error || t("error.invalidCode") }) });
		      }
		    } catch (err) {
		      setStatus({ type: "error", message: t("error.verifyOtp", { message: err.message }) });
		    } finally {
		      setVerifyingOtp(false);
		    }
		  }
		  async function changePassword() {
		    if (newPassword !== confirmPassword) {
		      setStatus({ type: "error", message: t("error.passwordMismatch") });
		      return;
		    }
		    if (newPassword.length < 8) {
		      setStatus({ type: "error", message: t("error.passwordTooShort") });
		      return;
		    }
		    setChangingPassword(true);
		    setStatus(null);
		    try {
		      const data = await api.changePassword(oldPassword, newPassword);
		      if (data.ok) {
		        setStatus({ type: "success", message: t("status.passwordChanged") });
		        setShowChangePassword(false);
		        setOldPassword("");
		        setNewPassword("");
		        setConfirmPassword("");
		        setTimeout(() => {
		          location.href = BASE + "/login";
		        }, 1500);
		      } else setStatus({ type: "error", message: t("error.changePassword", { message: data.error || t("error.unknown") }) });
		    } catch (err) {
		      setStatus({ type: "error", message: t("error.changePassword", { message: err.message }) });
		    } finally {
		      setChangingPassword(false);
		    }
		  }
		  async function logout() {
		    try {
		      const data = await api.logout();
		      if (data?.ok === true) {
		        location.href = BASE + "/login";
		        return;
		      }
		      if (data?.error === "session-revoke-failed") {
		        setSignOutFailed(true);
		        return;
		      }
		      setStatus({ type: "error", message: t("error.logout", { message: data?.error || t("error.unknown") }) });
		    } catch (err) {
		      setStatus({ type: "error", message: t("error.logout", { message: err.message }) });
		    }
		  }
		  if (loading) {
		    return /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("div", { style: { padding: "24px 0", fontSize: "13px", lineHeight: "20px", color: T.textSecondary }, children: t("loading") });
		  }
		  if (signOutFailed) {
		    return /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("div", { style: { paddingTop: "4px" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("h3", { style: { ...TYPE.heading, margin: "0 0 8px" }, children: t("signout.failed.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("p", { style: { ...DESC, margin: "0 0 16px" }, children: t("signout.failed.body") }),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(Button, { variant: "primary", onClick: () => {
		        location.href = BASE + "/login";
		      }, children: t("signout.failed.action") })
		    ] });
		  }
		  const notice = updateNotice(versionInfo?.update, t, versionInfo?.repository ?? "");
		  const secureState = cookieSecureState(cookieSecure, isHttps ? "https:" : "http:");
		  const secureEffective = cookieSecureEffective(secureState);
		  return /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)(import_jsx_runtime14.Fragment, { children: [
		    /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("div", { style: { paddingTop: "4px" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("h3", { style: {
		        ...TYPE.heading,
		        margin: "0 0 4px",
		        display: "flex",
		        alignItems: "center",
		        gap: "8px"
		      }, children: [
		        t("nav"),
		        versionInfo !== null && versionInfo.version !== "" && /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("span", { style: {
		          fontSize: "12px",
		          lineHeight: "18px",
		          padding: "0 8px",
		          borderRadius: "9px",
		          background: T.hover,
		          color: T.textSecondary,
		          fontWeight: 400
		        }, children: [
		          "v",
		          versionInfo.version
		        ] })
		      ] }),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("p", { style: { ...DESC, margin: "0 0 16px" }, children: t("header.desc") }),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		        OtpCard,
		        {
		          t,
		          enabled: otpEnabled,
		          digits,
		          enabling: enablingOtp,
		          onEnable: enableOTP,
		          showDisable: showDisableOtp,
		          onShowDisable: () => setShowDisableOtp(true),
		          code: disableOtpCode,
		          onCodeChange: setDisableOtpCode,
		          disabling: disablingOtp,
		          onDisable: disableOTP,
		          onCancelDisable: () => {
		            setShowDisableOtp(false);
		            setDisableOtpCode("");
		          }
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("div", { style: {
		        display: "flex",
		        gap: "12px",
		        flexWrap: "wrap",
		        alignItems: "stretch",
		        marginBottom: "12px"
		      }, children: [
		        /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		          PasswordCard,
		          {
		            t,
		            open: showChangePassword,
		            changing: changingPassword,
		            oldPassword,
		            newPassword,
		            confirmPassword,
		            onOpen: () => setShowChangePassword(true),
		            onCancel: () => {
		              setShowChangePassword(false);
		              setOldPassword("");
		              setNewPassword("");
		              setConfirmPassword("");
		            },
		            onOldChange: setOldPassword,
		            onNewChange: setNewPassword,
		            onConfirmChange: setConfirmPassword,
		            onSubmit: changePassword
		          }
		        ),
		        /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(SessionCard, { t, onLogout: logout })
		      ] }),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		        CookieSecureCard,
		        {
		          t,
		          secureState,
		          secureEffective,
		          mode: cookieSecure,
		          source: cookieSecureSource,
		          draft: cookieSecureDraft,
		          menuOpen: cookieMenuOpen,
		          saving: savingCookieSecure,
		          hint: cookieSecureHint,
		          onToggleMenu: () => setCookieMenuOpen((value) => !value),
		          onCloseMenu: () => setCookieMenuOpen(false),
		          onSelectMode: setCookieSecureDraft,
		          onSave: saveCookieSecure,
		          onReset: resetCookieSecure
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		        CookieNameCard,
		        {
		          t,
		          name: cookieName,
		          deploymentName: cookieNameDeployment,
		          source: cookieNameSource,
		          draft: cookieNameDraft,
		          saving: savingCookieName,
		          hint: cookieNameHint,
		          onChange: (value) => {
		            setCookieNameDraft(value);
		            if (cookieNameHint !== null) setCookieNameHint(null);
		          },
		          onSave: () => requestCookieNameChange(false),
		          onReset: () => requestCookieNameChange(true)
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		        SessionPersistenceCard,
		        {
		          t,
		          enabled: persistEnabled,
		          source: persistSource,
		          saving: persistSaving,
		          hint: persistHint,
		          onToggle: togglePersistence
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		        ProxyTrustCard,
		        {
		          t,
		          rules: proxyRules,
		          source: proxySource,
		          peer: proxyPeer,
		          header: proxyHeader,
		          draft: proxyDraft,
		          password: proxyPassword,
		          saving: proxySaving,
		          hint: proxyHint,
		          onDraftChange: (value) => {
		            setProxyDraft(value);
		            if (proxyHint !== null) setProxyHint(null);
		          },
		          onPasswordChange: (value) => {
		            setProxyPassword(value);
		            if (proxyHint !== null) setProxyHint(null);
		          },
		          onAddPeer: addProxyPeer,
		          onSave: saveProxyTrust,
		          onReset: resetProxyTrust
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		        AboutCard,
		        {
		          t,
		          versionInfo,
		          notice,
		          checkingUpdate,
		          onCheck: checkForUpdates
		        }
		      ),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(StatusBanner, { status })
		    ] }),
		    persistTarget !== null && /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		      SessionPersistenceDialog,
		      {
		        t,
		        target: persistTarget,
		        password: persistPassword,
		        saving: persistSaving,
		        hint: persistHint,
		        onPasswordChange: setPersistPassword,
		        onConfirm: confirmPersistence,
		        onCancel: cancelPersistence
		      }
		    ),
		    cookieNameDialog !== null && /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		      CookieNameDialog,
		      {
		        t,
		        currentName: cookieName,
		        targetName: cookieNameDialog.name,
		        reset: cookieNameDialog.reset,
		        saving: savingCookieName,
		        hint: cookieNameHint,
		        onConfirm: confirmCookieNameChange,
		        onCancel: cancelCookieNameChange
		      }
		    ),
		    showQRModal && qrData && /* @__PURE__ */ (0, import_jsx_runtime14.jsx)(
		      OtpSetupDialog,
		      {
		        t,
		        digits,
		        qrData,
		        otpCode,
		        setupDone,
		        backupCodes,
		        status,
		        verifyingOtp,
		        onClose: closeQRModal,
		        onCodeChange: setOtpCode,
		        onVerify: verifyOTPSetup,
		        onDone: () => {
		          location.href = BASE + "/login";
		        }
		      }
		    )
		  ] });
		}
		var inject = ["slots", "locale", "connection"];
		function installLanTrust(ctx) {
		  if (typeof location === "undefined" || !location.hostname) return;
		  const hn = location.hostname;
		  const loopback = hn === "localhost" || hn === "127.0.0.1" || hn === "::1" || hn === "[::1]" || hn === "0.0.0.0";
		  if (loopback) return;
		  let handle;
		  try {
		    handle = ctx.connection;
		  } catch {
		    return;
		  }
		  if (!handle || Object.getOwnPropertyDescriptor(handle, "isLoopback")?.get) return;
		  Object.defineProperty(handle, "isLoopback", {
		    get: () => true,
		    set: () => {
		    },
		    configurable: true,
		    enumerable: true
		  });
		}
		var BASE = typeof window !== "undefined" && window.__dshAuthGatewayBasePath__ || "";
		function apply(ctx) {
		  installLanTrust(ctx);
		  ctx.locale.register(NS, { zh, en });
		  const t = ctx.locale.bind(NS);
		  const api = {
		    getSettings: async () => (await fetch(BASE + "/login-api/settings")).json(),
		    getVersion: async () => (await fetch(BASE + "/login-api/version")).json(),
		    // Explicit on-demand check: the only path that makes the gateway contact
		    // the registry when automatic checks are off (the default).
		    checkForUpdates: async () => (await fetch(BASE + "/login-api/version?refresh=1")).json(),
		    enableOtp: async () => (await fetch(BASE + "/otp/enable", { method: "POST" })).json(),
		    verifyOtpSetup: async (otp) => (await fetch(BASE + "/otp/verify-setup", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ otp })
		    })).json(),
		    disableOtp: async (payload) => (await fetch(BASE + "/otp/disable", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify(payload)
		    })).json(),
		    changePassword: async (oldPassword, newPassword) => (await fetch(BASE + "/login/change", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ oldPassword, newPassword })
		    })).json(),
		    setCookieSecure: async (mode) => (await fetch(BASE + "/login-api/cookie-secure", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ mode })
		    })).json(),
		    resetCookieSecure: async () => (await fetch(BASE + "/login-api/cookie-secure", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ reset: true })
		    })).json(),
		    setCookieName: async (cookieName) => (await fetch(BASE + "/login-api/cookie-name", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ cookieName })
		    })).json(),
		    resetCookieName: async () => (await fetch(BASE + "/login-api/cookie-name", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ reset: true })
		    })).json(),
		    setSessionPersistence: async (enabled, password) => (await fetch(BASE + "/login-api/session-persistence", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ enabled, password })
		    })).json(),
		    setTrustedProxies: async (proxies, password) => (await fetch(BASE + "/login-api/trusted-proxies", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ proxies, password })
		    })).json(),
		    resetTrustedProxies: async (password) => (await fetch(BASE + "/login-api/trusted-proxies", {
		      method: "POST",
		      headers: { "content-type": "application/json" },
		      body: JSON.stringify({ reset: true, password })
		    })).json(),
		    logout: async () => (await fetch(BASE + "/login/logout", { method: "POST" })).json()
		  };
		  const injected = () => ({ api });
		  ctx.slots.inject("settings.section", () => ctx.slots.register({
		    name: "settings.section",
		    id: "user-settings",
		    order: 100,
		    label: () => t("nav"),
		    locale: NS,
		    inject: injected
		  }, UserSettingsPanel));
		  ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
		    name: "settings.section.icon",
		    id: "user-settings",
		    order: 100
		  }, SectionIcon));
		  const DetailGuide = ({ subject, t: seatT }) => {
		    const pkg = subject?.kind === "bundle" || subject?.kind === "row" ? subject.pkg : void 0;
		    if (pkg?.name !== "dsh-auth-gateway") return null;
		    const tr = seatT ?? t;
		    return /* @__PURE__ */ (0, import_jsx_runtime14.jsxs)("section", { style: { marginTop: "12px" }, children: [
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("div", { style: CARD_TITLE, children: tr("detail.guide.title") }),
		      /* @__PURE__ */ (0, import_jsx_runtime14.jsx)("p", { style: { ...DESC, margin: "4px 0 0" }, children: tr("detail.guide.body") })
		    ] });
		  };
		  ctx.slots.inject("plugins.detail.section", () => ctx.slots.register({
		    name: "plugins.detail.section",
		    id: "auth-gateway-guide",
		    order: 0,
		    locale: NS
		  }, DetailGuide));
		}

		return module.exports;
	}
});

//# sourceMappingURL=index.js.map
