import { useEffect, useRef, useState } from "react";
import { tracedFetch } from "./tavern-trace";
import { idempotencyKey } from "./tavern-model";

const path = "/api/v1/demo/reset";
type ResetPayload = { idempotency_key: string; confirm: "RESET" };
export type DemoResetNotice = { title: string; message: string };

export function useDemoReset(onConfirmed: (key: string) => Promise<void>) {
  const [enabled, setEnabled] = useState(false);
  const [running, setRunning] = useState(false);
  const [retryPayload, setRetryPayload] = useState<ResetPayload | null>(null);
  const [notice, setNotice] = useState<DemoResetNotice | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), 10000);
    void tracedFetch("reset-check", path, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const result = await response.json();
      if (!controller.signal.aborted) setEnabled(result.enabled === true);
    }).catch(() => { /* An unknown capability must not expose destructive controls. */ });
    return () => { window.clearTimeout(timeout); controller.abort(); };
  }, []);

  async function send(payload: ResetPayload) {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    try {
      const response = await tracedFetch("reset", path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (response.status >= 500) throw new Error("unknown outcome");
      if (!response.ok) {
        setRetryPayload(null);
        if (result?.error === "demo_reset_disabled") {
          setEnabled(false);
          setNotice({ title: "Сброс недоступен", message: "Этот экземпляр больше не разрешает сбрасывать демо." });
        } else if (result?.error === "demo_reset_not_pristine") {
          setNotice({ title: "Демо не сброшено", message: "Состав героев или товаров изменился. Чтобы сохранить эти данные, сервер отменил сброс." });
        } else if (result?.error === "stale_idempotency_key") {
          setNotice({ title: "Данные уже обновились", message: "После этой попытки демо было сброшено снова. Обновите список, прежде чем продолжать." });
        } else {
          setNotice({ title: "Демо не сброшено", message: "Сервер отклонил запрос. Попробуйте ещё раз." });
        }
        return;
      }
      if (result?.status !== "reset") throw new Error("invalid receipt");
      await onConfirmed(payload.idempotency_key);
      setNotice(null);
      setRetryPayload(null);
    } catch {
      setRetryPayload(payload);
      setNotice({ title: "Результат сброса не подтверждён", message: "Ответ не получен. Нажмите «Повторить сброс»: новый сброс не запустится." });
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  }

  return {
    enabled, running, notice, pending: !!retryPayload,
    confirm: () => { if (enabled && !retryPayload) void send({ idempotency_key: idempotencyKey(), confirm: "RESET" }); },
    retry: () => { if (retryPayload) void send(retryPayload); },
  };
}

export type DemoResetState = ReturnType<typeof useDemoReset>;
