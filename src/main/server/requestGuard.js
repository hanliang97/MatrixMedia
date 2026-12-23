"use strict";
// 每个 GUI 实例独立签发令牌。仅凭本机来源无法确认请求来自当前实例。
const crypto = require("crypto");

const SERVER_REQUEST_TOKEN = crypto.randomBytes(24).toString("hex");

function isTrustedLocalRequest(req) {
  return Boolean(req && req.headers && req.headers["x-matrix-token"] === SERVER_REQUEST_TOKEN);
}

module.exports = { SERVER_REQUEST_TOKEN, isTrustedLocalRequest };
