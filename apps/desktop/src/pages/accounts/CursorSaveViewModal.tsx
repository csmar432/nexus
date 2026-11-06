/**
 * 「存为视图」：给 Cursor 账号页此刻这组状态 / 筛选 / 排序起个名字。
 *
 * 替掉以前的 `window.prompt`：那个原生框在桌面端里像一条系统报错，重名、撞内建视图的名字也只能
 * 按下去之后才说。这里边打边判（`viewNameProblem`），错就写在输入框下面，按钮跟着灰掉；
 * 名字上面列着这一组会记住什么，存之前就知道存的是哪几个筛子。
 */
import { useId, useState } from "react";
import { POOL_FILTER_LABEL } from "../../accounts/pools";
import { DEFAULT_VIEW, viewNameProblem, type SavedView, type ViewSpec } from "../../accounts/views";
import { AVAIL_LABEL, PLAN_FILTER_LABEL, QUOTA_LABEL, SORT_LABEL } from "../../ui/accounts";
import { Modal } from "../../ui/primitives";
import "./acct-cursor.css";

/** 这一组和默认相比多下了哪几样，按工具栏上从左到右的顺序。 */
export function specSummary(spec: ViewSpec): string[] {
  const out: string[] = [];
  if (spec.archived) out.push("已归档");
  if (spec.avail !== "all") out.push(AVAIL_LABEL[spec.avail]);
  if (spec.plan !== "all") out.push(PLAN_FILTER_LABEL[spec.plan]);
  if (spec.pool !== "any") out.push(POOL_FILTER_LABEL[spec.pool]);
  if (spec.quota !== "all") out.push(QUOTA_LABEL[spec.quota]);
  if (spec.tag !== "all") out.push(spec.tag === "_untagged" ? "未分组" : `分组 ${spec.tag}`);
  if (spec.sort !== DEFAULT_VIEW.sort) out.push(`按${SORT_LABEL[spec.sort]}排`);
  return out;
}

export function CursorSaveViewModal({
  spec,
  saved,
  onClose,
  onSave,
}: {
  spec: ViewSpec;
  /** 已存的视图：重名就地报错。 */
  saved: SavedView[];
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const errId = useId();
  const problem = viewNameProblem(name, saved);
  const trimmed = name.trim();
  const ready = trimmed !== "" && problem == null;
  const parts = specSummary(spec);

  function submit() {
    if (ready) onSave(trimmed);
  }

  return (
    <Modal
      compact
      className="cur-modal"
      title="存为视图"
      subtitle="下次在「筛选与排序」里选它，一步回到这一组。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={!ready} onClick={submit}>
            存为视图
          </button>
        </>
      }
    >
      <form
        className="cur-view-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {parts.length > 0 ? (
          <div className="cur-view-sum">
            <span className="cur-view-sum-k">会记住</span>
            <span className="cur-view-sum-v">{parts.join(" · ")}</span>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor={`${errId}-name`}>名字</label>
          <input
            id={`${errId}-name`}
            className="input"
            autoFocus
            autoComplete="off"
            maxLength={24}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="如「付费还能用」「这周到期」"
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? errId : undefined}
          />
          {problem ? (
            <span id={errId} className="cur-field-err" role="alert">
              {problem}
            </span>
          ) : null}
        </div>
        {/* 让回车能提交。 */}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
