export type TavernErrorActionId = "quantity" | "hero" | "earned" | "refresh" | "retry";

export type TavernErrorInfo = {
  title: string;
  message: string;
  help?: string;
  field?: "quantity" | "earned";
  refresh?: "menu" | "adventurers" | "all";
  action?: { id: TavernErrorActionId; label: string };
};

export type TavernErrorContext = {
  flow?: "order" | "loot";
  refreshed?: "updated" | "failed";
  httpStatus?: number;
};

const refreshAction = { id: "refresh", label: "Обновить список" } as const;

const unknownOutcome: TavernErrorInfo = {
  title: "Результат не подтверждён",
  message: "Ответ не получен. Повторите тот же запрос: нового списания не будет.",
  help: "Не создавайте новую операцию, пока не узнаете результат этой.",
  action: { id: "retry", label: "Повторить запрос" },
};

function invalidForm(flow?: TavernErrorContext["flow"]): TavernErrorInfo {
  return {
    title: "Проверьте данные",
    message: flow === "order"
      ? "Проверьте выбранного героя, товар и количество."
      : flow === "loot"
        ? "Проверьте героя и сумму пополнения."
        : "Проверьте поля и отправьте запрос ещё раз.",
    help: flow === "loot" ? "Сумма должна быть целым числом больше нуля." : undefined,
    action: flow === "order"
      ? { id: "quantity", label: "Проверить количество" }
      : flow === "loot"
        ? { id: "earned", label: "Проверить сумму" }
        : undefined,
  };
}

// These are client-owned messages. Server detail, raw response bodies and
// exception strings must never be shown in place of these explanations.
export function describeTavernError(code: string | undefined, context: TavernErrorContext = {}): TavernErrorInfo {
  if (
    code === "unknown_outcome" || code === "temporarily_unavailable" || code === "internal_error"
    || (context.httpStatus !== undefined && context.httpStatus >= 500)
  ) {
    return context.flow === "loot"
      ? { ...unknownOutcome, message: "Ответ не получен. Повторите тот же запрос: нового начисления не будет." }
      : unknownOutcome;
  }

  if (code === "invalid_request" || context.httpStatus === 422) {
    return invalidForm(context.flow);
  }

  switch (code) {
    case "out_of_stock":
      if (context.refreshed === "failed") {
        return {
          title: "Не хватает товара",
          message: "На складе уже нет нужного количества. Не удалось обновить остатки.",
          help: "Обновите список, чтобы увидеть доступное количество.",
          action: refreshAction,
        };
      }
      return {
        title: "Не хватает товара",
        message: context.refreshed === "updated"
          ? "На складе уже нет нужного количества. Остатки обновлены."
          : "На складе уже нет нужного количества.",
        help: "Уменьшите количество или выберите другой товар.",
        field: "quantity",
        refresh: context.refreshed ? undefined : "menu",
        action: { id: "quantity", label: "Изменить количество" },
      };
    case "cannot_read_magic":
      return {
        title: "Свиток недоступен этому герою",
        message: "Свитки может покупать только маг.",
        help: "Выберите мага или другой товар.",
        refresh: "adventurers",
        action: { id: "hero", label: "Выбрать мага" },
      };
    case "cursed_no_potions":
      return {
        title: "Зелье недоступно этому герою",
        message: "Проклятые герои не могут покупать зелья.",
        help: "Выберите другого героя или другой товар.",
        refresh: "adventurers",
        action: { id: "hero", label: "Выбрать героя" },
      };
    case "not_enough_gold":
      return {
        title: "Недостаточно золота",
        message: "У героя не хватает золота.",
        help: "Уменьшите количество или пополните кошелёк.",
        refresh: "adventurers",
        action: { id: "earned", label: "Перейти к сдаче лута" },
      };
    case "balance_limit_exceeded":
      return {
        title: "Превышен лимит кошелька",
        message: "В кошельке не хватит места для такой суммы.",
        help: "Введите меньшую сумму.",
        field: "earned",
        refresh: "adventurers",
        action: { id: "earned", label: "Изменить сумму" },
      };
    case "adventurer_not_found":
      return {
        title: "Герой больше не доступен",
        message: "Выбранного героя нет в списке.",
        help: "Обновите список и выберите другого героя.",
        refresh: "adventurers",
        action: refreshAction,
      };
    case "item_not_found":
      return {
        title: "Товар больше не доступен",
        message: "Выбранного товара нет на складе.",
        help: "Обновите остатки и выберите другой товар.",
        refresh: "menu",
        action: refreshAction,
      };
    case "idempotency_key_reused":
      return {
        title: "Запрос не выполнен",
        message: "Этот запрос не выполнен: его ключ уже относится к другой операции.",
        help: "Обновите данные и, если покупка или пополнение всё ещё нужны, создайте новую операцию.",
        action: refreshAction,
      };
    case "request_too_large":
      return {
        title: "Запрос слишком большой",
        message: "Сервер отклонил запрос. Проверьте поля и отправьте его снова.",
      };
    case "load_failed":
      return {
        title: "Данные не загрузились",
        message: "Не удалось загрузить данные. Попробуйте обновить список.",
        action: refreshAction,
      };
    case "hero_refresh_failed":
      return {
        title: "Данные героя не обновились",
        message: "Не удалось обновить данные героя. Обновите список перед следующей операцией.",
        action: refreshAction,
      };
    case "refresh_after_success_failed":
      return {
        title: "Операция выполнена",
        message: "Операция выполнена, но не удалось обновить данные. Обновите список перед следующей операцией.",
        help: "Не повторяйте покупку или пополнение: сервер уже подтвердил результат.",
        action: refreshAction,
      };
    default:
      return {
        title: "Операция отклонена",
        message: "Операция отклонена. Проверьте данные и попробуйте снова.",
      };
  }
}
