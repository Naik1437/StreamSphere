from fastapi.testclient import TestClient

from app import app

client = TestClient(app)
A = {"id": "ccc85424-bb73-4142-b6f9-8289322ca613", "category": "Nature"}
B = {"id": "3ae018ed-0803-4a34-a6a6-f81d9aadb769", "category": "Nature"}
C = {"id": "4ec81943-a82b-466e-a55d-b28ec7251423", "category": "Science"}

def test_cold_start_keeps_catalog_order():
    assert client.post("/recommend", json={"catalog": [C, B]}).json() == {
        "ids": [C["id"], B["id"]], "watch_seconds": 0,
        "titles_watched": 0, "cold_start": True,
    }

def test_affinity_prioritizes_unwatched_category():
    response = client.post("/recommend", json={"catalog": [C, A, B], "history": [{**A, "seconds": 15}]})
    assert response.json()["ids"] == [B["id"], C["id"]]

def test_empty_catalog_and_duplicate_ids_are_safe():
    assert client.post("/recommend", json={"catalog": []}).json()["ids"] == []
    response = client.post("/recommend", json={"catalog": [A, A, B], "history": [{**A, "seconds": 0}]})
    assert response.status_code == 200
    assert response.json()["ids"] == [A["id"], B["id"]]

def test_recommendations_are_bounded_and_omit_watched_titles():
    catalog = [{"id": f"00000000-0000-0000-0000-{index:012d}", "category": "Nature"} for index in range(30)]
    history = [{**catalog[index], "seconds": 10} for index in range(20)]
    result = client.post("/recommend", json={"catalog": catalog, "history": history}).json()
    assert len(result["ids"]) == 10
    assert not set(result["ids"]).intersection(item["id"] for item in history)

def test_rejects_invalid_watch_duration():
    assert client.post("/recommend", json={"catalog": [A], "history": [{**A, "seconds": -1}]}).status_code == 422
