import { useEffect, useState } from "react";
import { api, fmt, ShiftRef } from "./types";
const titles: Record<string, string> = {
  shifts: "Смены",
  states: "Состояния станков",
  cycles: "Циклы",
  messages: "Сообщения",
  notes: "Заметки",
  quality: "Качество",
  planned_breaks: "Плановые перерывы",
};
type Row = Record<string, string | number>;
export function SourceRecords({ rows }: { rows: ShiftRef[] }) {
  const [counts, Counts] = useState<{ kind: string; count: number }[]>([]),
    [kind, Kind] = useState(""),
    [id, Id] = useState(rows[0]?.id),
    [offset, Offset] = useState(0),
    [page, Page] = useState<{ total: number; records: Row[] } | null>(null),
    [error, ErrorMsg] = useState("");
  const sid = id || rows[0]?.id;
  useEffect(() => {
    let live = true;
    api<typeof counts>("/sources/records")
      .then((r) => live && Counts(r))
      .catch((e) => live && ErrorMsg(e.message));
    return () => {
      live = false;
    };
  }, [rows]);
  useEffect(() => {
    let live = true;
    Page(null);
    if (sid && kind)
      api<NonNullable<typeof page>>(
        `/shifts/${sid}/records/${kind}?offset=${offset}&limit=8`,
      )
        .then((r) => live && Page(r))
        .catch((e) => live && ErrorMsg(e.message));
    return () => {
      live = false;
    };
  }, [sid, kind, offset]);
  return (
    <section>
      <h2>Импортированные записи</h2>
      {error && <p role="alert">{error}</p>}
      {!counts.length ? (
        <p>После импорта здесь появятся исходные таблицы.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Тип схемы</th>
                <th>Файл</th>
                <th>Записей</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {Object.entries(titles).map(([k, n]) => (
                <tr key={k}>
                  <td>{n}</td>
                  <td>{k}.csv</td>
                  <td>{fmt(counts.find((c) => c.kind === k)?.count || 0)}</td>
                  <td>
                    <button
                      className="textlink"
                      onClick={() => {
                        Kind(k);
                        Offset(0);
                      }}
                    >
                      Открыть записи ↗
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {kind && (
        <div className="source-rows">
          <div className="dialog-head">
            <h3>{kind}.csv</h3>
            <select
              aria-label="Смена исходных записей"
              value={sid}
              onChange={(e) => {
                Id(+e.target.value);
                Offset(0);
              }}
            >
              {rows.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.code} · {s.machine}
                </option>
              ))}
            </select>
            <button onClick={() => Kind("")}>Закрыть</button>
          </div>
          {page && (
            <>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      {Object.keys(page.records[0] || {}).map((k) => (
                        <th key={k}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {page.records.map((r, i) => (
                      <tr key={i}>
                        {Object.keys(page.records[0]).map((k) => (
                          <td key={k}>{r[k]}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="pager">
                <button disabled={!offset} onClick={() => Offset(offset - 8)}>
                  Назад
                </button>
                {page.total ? offset + 1 : 0}–{offset + page.records.length} из{" "}
                {page.total}
                <button
                  disabled={offset + 8 >= page.total}
                  onClick={() => Offset(offset + 8)}
                >
                  Далее
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
