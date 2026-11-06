import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Message } from "../../ipc/playground";
import { Feed } from "./Feed";
import type { Run } from "./runs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom 没有元素级的 scrollTo；消息流挂上来时会调它贴底。
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function msg(p: Partial<Message> & Pick<Message, "id" | "role">): Message {
  return { threadId: "t", seq: 0, content: "", thinking: null, model: "claude-sonnet-5", routed: null, usage: null, error: null, durationMs: 1200, ttftMs: null, createdAt: "2026-11-05T00:00:00Z", images: [], ...p };
}

const ask = msg({ id: "u", role: "user", content: "写一首诗" });

function render(props: Partial<Parameters<typeof Feed>[0]> & { messages: Message[] }): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() =>
    r.render(
      <Feed
        kind="chat"
        run={undefined}
        onRegenerate={vi.fn()}
        onReveal={vi.fn(() => Promise.resolve())}
        onDeleteMessage={vi.fn()}
        onDeleteImage={vi.fn(() => Promise.resolve())}
        {...props}
      />,
    ),
  );
  return host;
}

describe("用户自己按的停止", () => {
  it("回复底部一行中性的「已停止」，没有错误卡、没有 role=alert，「重新生成」还在", () => {
    const el = render({ messages: [ask, msg({ id: "a", role: "assistant", content: "床前明月光", error: "已停止。" })] });
    expect(el.querySelector(".pg-stopped")?.textContent).toBe("已停止");
    expect(el.querySelector(".pg-error-card")).toBeNull();
    expect(el.querySelector("[role=alert]")).toBeNull();
    expect(el.querySelector('[aria-label="重新生成"]')).not.toBeNull();
    expect(el.querySelector(".pg-msg.keep-acts")).not.toBeNull();
  });
});

describe("错误卡", () => {
  it("标题说人话，原始码小字放副行；历史里的错误卡不带 role=alert", () => {
    const el = render({ messages: [ask, msg({ id: "a", role: "assistant", error: "ERROR_RATE_LIMITED: 上游限流，稍后再试。" })] });
    expect(el.querySelector(".pg-error-title")?.textContent).toBe("请求被限流");
    expect(el.querySelector(".pg-error-msg")?.textContent).toBe("上游限流，稍后再试。");
    expect(el.querySelector(".pg-error-code")?.textContent).toBe("ERROR_RATE_LIMITED");
    expect(el.querySelector("[role=alert]")).toBeNull();
    // 出口是卡上的「重试」，不再另摆一枚「重新生成」。
    expect(el.querySelector(".pg-error-retry")).not.toBeNull();
    expect(el.querySelector('[aria-label="重新生成"]')).toBeNull();
  });

  it("正在发生的那一张才 role=alert", () => {
    const run: Run = { requestId: "r", threadId: "t", kind: "chat", prompt: null, attachments: [], text: "半截", thinking: "", routed: null, usage: null, startedAt: Date.now(), error: "rate_limit error: 慢一点", done: false };
    const el = render({ messages: [ask], run });
    expect(el.querySelector("[role=alert] .pg-error-title")?.textContent).toBe("请求被限流");
  });
});

describe("视频不沿用图片的说法", () => {
  it("视频会话写「删除这段视频」，绘图会话写「删除这一批图」", () => {
    const failed = msg({ id: "a", role: "assistant", error: "上游超时：等了 5 分钟" });
    const video = render({ kind: "video", messages: [ask, failed] });
    expect(video.querySelector('[aria-label="删除这段视频"]')).not.toBeNull();
    expect(video.querySelector('[aria-label="删除这一批图"]')).toBeNull();
    act(() => root?.unmount());
    host?.remove();

    const image = render({ kind: "image", messages: [ask, failed] });
    expect(image.querySelector('[aria-label="删除这一批图"]')).not.toBeNull();
  });

  it("出图 / 视频被停掉：同样是中性小字", () => {
    const el = render({ kind: "video", messages: [ask, msg({ id: "a", role: "assistant", error: "已停止。" })] });
    expect(el.querySelector(".pg-stopped")).not.toBeNull();
    expect(el.querySelector(".pg-error-card")).toBeNull();
  });
});
