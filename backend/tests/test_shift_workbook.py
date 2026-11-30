"""Сверка Excel с производственными данными и правами обычного HTTP-клиента."""

from io import BytesIO

from openpyxl import load_workbook

from app.reporting.shift_workbook import XLSX_MEDIA

ORG = "/api/v1/organizations/raduga-demo"


def test_workbook_s01_s10_and_scoped_access(as_user, app_, monkeypatch):
    manager = as_user("anna")
    shifts = manager.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    by_code = {row["external_id"]: f"{ORG}/shifts/{row['id']}" for row in shifts}
    for code in ("S01", "S10"):
        path = by_code[code]
        with monkeypatch.context() as patch:

            def unexpected_cycles(*args):
                raise AssertionError("Для сменного итога не нужен журнал циклов")

            patch.setattr("app.shifts.queries.shift_cycles", unexpected_cycles)
            exported = manager.get(path + "/accounting.xlsx")
        exported.raise_for_status()
        assert exported.headers["content-type"] == XLSX_MEDIA
        assert "attachment" in exported.headers["content-disposition"]
        analysis = manager.get(path + "/analysis").json()
        book = load_workbook(BytesIO(exported.content))
        assert book.sheetnames == ["Сменный итог", "Подтверждённые остановки"]
        facts = dict(book.worksheets[0].values)
        assert facts["Смена"] == code and facts["Станок"] == analysis["context"]["machine"]
        assert facts["Незавершённые разборы"] == analysis["accounting"]["pending_events"]
        assert facts["Покрытие данных"] == analysis["metrics"]["coverage"]
        if code == "S01":
            assert (facts["Задание, шт"], facts["Годные, шт"], facts["Всего простоя, мин"], facts["OEE"]) == (
                1500,
                1368,
                50,
                0.76,
            )
        else:
            assert facts["Годные по учтённой части, шт"] == 2757 and facts["OEE"] is None
            assert facts["Без связи, мин"] == 100 and "без связи" in facts["Причины неполноты"]
            assert "зарегистрированные циклы" in facts["Причины неполноты"]

    denied = as_user("alexey").get(by_code["S01"] + "/accounting.xlsx")
    assert denied.status_code == 404 and denied.json()["error"]["code"] == "not_found"
    assert as_user("bob").get(by_code["S01"].replace("raduga-demo", "org-b") + "/accounting.xlsx").status_code == 404
    route = app_.openapi()["paths"]["/api/v1/organizations/{org_slug}/shifts/{shift_id}/accounting.xlsx"]
    assert list(route["get"]["responses"]["200"]["content"]) == [XLSX_MEDIA]
