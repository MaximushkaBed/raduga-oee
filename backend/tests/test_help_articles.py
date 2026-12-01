"""Публичная справка доступна до входа и не раскрывает данные организаций."""

from fastapi.testclient import TestClient


def test_public_article_catalog_filters_and_read(app_):
    api = TestClient(app_)
    url = "/api/v1/help/articles"
    catalog = api.get(url).json()
    assert catalog["total"] == len(catalog["data"]) >= 4
    assert all("content" not in row and row["language"] == "ru" for row in catalog["data"])
    result = api.get(url, params={"q": "  ДОСТУПНОСТЬ, ПРОИЗВОДИТЕЛЬНОСТЬ ", "type": "article"}).json()
    assert [a["slug"] for a in result["data"]] == ["oee"]
    article = api.get(url + "/oee").json()
    assert article["id"] == result["data"][0]["id"] and article["version"] >= 1 and article["content"]
    assert article["related_actions"][0]["permission"] == "production.read"
    # роли из матрицы прав: читать смены может мастер, а администратор без производственной роли — нет
    roles = article["related_actions"][0]["roles"]
    assert "Мастер" in roles and "Администратор" not in roles
    members = api.get(url + "/members").json()["related_actions"][0]
    assert members["permission"] == "org.members.read" and members["roles"] == ["Владелец", "Администратор"]
    demos = api.get(url, params={"type": "demo"}).json()
    assert {row["slug"] for row in demos["data"]} == {"s01-tour", "s10-tour", "days21-tour"}
    assert api.get(url + "/days21-tour").json()["tour"] == "days21"
    assert api.get(url + "/s10-tour").json()["tour"] == "s10"
    assert api.get(url + "/s01-tour").json()["tour"] == "s01"
    for params in ({"q": "несуществующее название"}, {"language": "en"}):
        assert api.get(url, params=params).json() == {"data": [], "total": 0}
    for path in ("/unknown", "/oee?language=en"):
        missing = api.get(url + path)
        assert missing.status_code == 404 and missing.json()["request_id"] == missing.headers["X-Request-ID"]
    assert api.get(url, params={"type": "unknown"}).status_code == 422
    assert api.get(url, params={"q": "a" * 201}).status_code == 422
