// 必须在所有业务模块之前求值，确保 src/ui/platform.ts 读取到 IS_WEB_ADMIN = true。
(window as { __NEXUS_WEB_ADMIN__?: boolean }).__NEXUS_WEB_ADMIN__ = true;
export {};
