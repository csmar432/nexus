import { describe, expect, it } from "vitest";
import { codeTitle, formatErrorMessage, isStoppedError, looksLikeCode } from "./errors";

describe("formatErrorMessage", () => {
  it("把认得的内部码换成人话，代号退到副行", () => {
    expect(formatErrorMessage("ERROR_RATE_LIMITED: 上游限流，稍后再试。")).toEqual({
      title: "请求被限流",
      message: "上游限流，稍后再试。",
      code: "ERROR_RATE_LIMITED",
    });
    // 网关的「kind error: …」写法。
    expect(formatErrorMessage("quota error: 这个号这个月的额度用完了")).toEqual({
      title: "额度用尽",
      message: "这个号这个月的额度用完了",
      code: "quota error",
    });
  });

  it("不认得的代号不当标题：标题兜底，代号照样留在副行", () => {
    expect(formatErrorMessage("ERROR_SOMETHING_NEW: 看不懂的事")).toEqual({ title: "请求失败", message: "看不懂的事", code: "ERROR_SOMETHING_NEW" });
    expect(formatErrorMessage("ERROR_RATE_LIMITED")).toEqual({ title: "请求被限流", message: "", code: "ERROR_RATE_LIMITED" });
  });

  it("前缀本来就是人话时原样当标题，不带代号", () => {
    expect(formatErrorMessage("[网关错误] 上游连接中断：error sending request")).toEqual({ title: "上游连接中断", message: "error sending request" });
    expect(formatErrorMessage("Google Antigravity 上游返回 403：账号需要先在浏览器里完成验证").title).toBe("Google Antigravity 上游返回 403");
  });

  it("前缀 + JSON：取里面的 message，code 进副行；没有人话前缀时按 code 起标题", () => {
    expect(formatErrorMessage('Kiro 额度用尽：{"message":"本月额度已用完","reason":"MONTHLY_REQUEST_COUNT"}')).toEqual({
      title: "Kiro 额度用尽",
      message: "本月额度已用完",
      code: "MONTHLY_REQUEST_COUNT",
    });
    expect(formatErrorMessage('{"error":{"message":"Rate limit reached","type":"rate_limit_error"}}')).toEqual({
      title: "请求被限流",
      message: "Rate limit reached",
      code: "rate_limit_error",
    });
  });

  it("一整句话：标题兜底；已经出过正文的写「回复中断」", () => {
    expect(formatErrorMessage("模型没有返回内容。")).toEqual({ title: "请求失败", message: "模型没有返回内容。" });
    expect(formatErrorMessage("连接被重置", true).title).toBe("回复中断");
    expect(formatErrorMessage("").message).toBe("发生未知错误");
  });

  it("网址里的冒号不算前缀", () => {
    expect(formatErrorMessage("https://api.example.com 连不上").title).toBe("请求失败");
  });

  it("「上游原话：」后面的原文退到副行，前半句照常拆成标题和正文", () => {
    const upstream = "ERROR_NOT_HIGH_ENOUGH_PERMISSIONS: Access Denied: Developer, Sand, training, or local agent loop access required";
    expect(formatErrorMessage(`没有权限（403）：这个 Cursor 号没有生图权限。换一个有这项权限的号再试。上游原话：${upstream}`)).toEqual({
      title: "没有权限（403）",
      message: "这个 Cursor 号没有生图权限。换一个有这项权限的号再试。",
      code: upstream,
    });
    // 后面什么都没有就不拆，原样当正文。
    expect(formatErrorMessage("这个号出不了图。上游原话：")).toEqual({ title: "请求失败", message: "这个号出不了图。上游原话：" });
  });
});

describe("looksLikeCode / codeTitle", () => {
  it("只认代号的长相，英文单词和中文都不算", () => {
    expect(looksLikeCode("ERROR_RATE_LIMITED")).toBe(true);
    expect(looksLikeCode("model_not_found")).toBe(true);
    expect(looksLikeCode("rate_limit error")).toBe(true);
    expect(looksLikeCode("quota")).toBe(true);
    expect(looksLikeCode("Error")).toBe(false);
    expect(looksLikeCode("Failed")).toBe(false);
    expect(looksLikeCode("上游连接中断")).toBe(false);
    expect(looksLikeCode("HTTP 429")).toBe(false);
  });

  it("查表不分大小写，去掉 ERROR_ 前缀", () => {
    expect(codeTitle("ERROR_BAD_MODEL_NAME")).toBe("模型不可用");
    expect(codeTitle("RATE_LIMITED")).toBe("请求被限流");
    expect(codeTitle("ERROR_NOPE_NOPE")).toBeNull();
    expect(codeTitle(undefined)).toBeNull();
  });
});

describe("isStoppedError", () => {
  it("认得用户自己按的停止", () => {
    expect(isStoppedError("已停止。")).toBe(true);
    expect(isStoppedError("已停止")).toBe(true);
    expect(isStoppedError(" cancelled ")).toBe(true);
    expect(isStoppedError("已停止：上游超时")).toBe(false);
    expect(isStoppedError("ERROR_RATE_LIMITED: 上游限流")).toBe(false);
    expect(isStoppedError(null)).toBe(false);
  });
});
