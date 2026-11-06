/**
 * 邮箱打码：全应用一份开关。账号页右上角那枚眼睛切的就是它；概览的请求表、实时请求流、
 * 切号页都照它显示，不再一处打码、一处明文。
 */
import { useEffect, useState } from "react";
import { maskEmail } from "./format";

const KEY = "nexus.accounts.masked";
const EVENT = "nexus:mask-changed";

export function readMasked(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setMasked(next: boolean) {
  try {
    localStorage.setItem(KEY, next ? "1" : "0");
  } catch {
    /* 记不住就当次有效 */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
}

/** `[masked, setMasked]`，跨组件同步。 */
export function useEmailMask(): [boolean, (next: boolean) => void] {
  const [masked, set] = useState(readMasked);
  useEffect(() => {
    const on = () => set(readMasked());
    window.addEventListener(EVENT, on);
    window.addEventListener("storage", on);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener("storage", on);
    };
  }, []);
  return [masked, setMasked];
}

/** 按开关显示一个账号标识；不像邮箱的（供应商名、设备名）原样给。 */
export function shownEmail(value: string | null | undefined, masked: boolean): string {
  if (!value) return "";
  return masked && value.includes("@") ? maskEmail(value) : value;
}
