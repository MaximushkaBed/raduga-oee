export type User = {
  username: string;
  display_name: string;
  organization_id: string;
  role: string;
  machines: string[];
};
export type ShiftRef = {
  id: number;
  code: string;
  machine: string;
  product: string;
  start: string;
  end: string;
  target: number;
  metrics: Metrics;
  cycle_count: number;
  stops: (State & { seconds: number; category: string | null })[];
};
export type Shift = {
  machine_id: string;
  shift_id: string;
  product: string;
  start: string;
  end: string;
  planned_seconds: number;
  target_good: number;
  ideal_cycle_s: number;
  active_cavities: number;
};
export type State = {
  record_id: string;
  start: string;
  end: string;
  state: string;
};
export type Cycle = {
  cycle_no: number;
  end: string;
  duration_s: number;
  produced: number;
};
export type RecordRow = {
  record_id: string;
  time?: string;
  start?: string;
  end?: string;
  message?: string;
  comment?: string;
};
export type Decision = {
  author: string;
  created_at: string;
  revision: number;
  category: string;
  comment: string;
};
export type Analysis = {
  status: string;
  result: {
    conflict: boolean;
    model: string;
    category: string | null;
    status: string;
    explanation: string;
    evidence_ids: string[];
  } | null;
};
export type Stop = State & {
  seconds: number;
  history: Decision[];
  analysis: Analysis | null;
  evidence: RecordRow[];
};
export type Metrics = {
  counterfactual: null | {
    produced: number;
    expected_good: number;
    expected_rejected: number;
    gain: number;
    oee: number;
  };
  good: number;
  produced: number;
  rejected: number;
  complete: boolean;
  shortage: number | null;
  fulfillment: number | null;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  oee: number | null;
  coverage: number | null;
  run: number;
  stop: number;
  unknown: number;
  ideal_seconds_per_piece: number;
  maximum: number;
  stop_loss: number | null;
  speed_loss: number | null;
};
export type Episode = {
  id: number;
  start: string;
  end: string;
  cycle_count: number;
  produced: number;
  mean_cycle_s: number;
  ideal_cycle_s: number;
  lost_seconds: number;
  equivalent_pieces: number;
};
export type EpisodePage = {
  episode: Episode;
  cycles: Cycle[];
  next_offset: number | null;
  evidence: RecordRow[];
};
export type Detail = {
  episodes: Episode[];
  shift: Shift;
  metrics: Metrics;
  states: State[];
  cycles: Cycle[];
  events: Stop[];
  minutes: Record<string, number>;
};
export const labels: Record<string, string> = {
  pending: "На проверке",
  failure: "Поломка",
  changeover: "Переналадка",
  material_wait: "Ожидание сырья",
  other: "Иное",
};
export const fmt = (v: number | null, d = 1) =>
  v === null ? "—" : v.toLocaleString("ru-RU", { maximumFractionDigits: d });
export const pct = (v: number | null) =>
  v === null ? "—" : fmt(100 * v, 2) + "%";
export const time = (v: string) =>
  new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Almaty",
  }).format(new Date(v));
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch("/api/v1" + path, init);
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(
      typeof err.detail === "string"
        ? err.detail
        : "Ошибка запроса " + r.status,
    );
  }
  return r.json();
}

export const localDate = (v: string) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Almaty" }).format(
    new Date(v),
  );
export const dateLabel = (v: string) =>
  new Date(v).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Almaty",
  });
