from collections import defaultdict
from hmac import compare_digest
import os
from uuid import UUID

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="StreamSphere Recommendations")

class Item(BaseModel):
    id: UUID
    category: str = Field(min_length=1, max_length=50)

class Watch(Item):
    seconds: float = Field(ge=0, le=86400)

class Inputs(BaseModel):
    catalog: list[Item] = Field(max_length=100)
    history: list[Watch] = Field(default_factory=list, max_length=100)

@app.get("/health")
def health():
    return {"status": "ok"}

@app.post("/recommend")
def recommend(data: Inputs, authorization: str = Header(default="")):
    token = os.getenv("ANALYTICS_TOKEN")
    if token and not compare_digest(authorization.encode(), ("Bearer " + token).encode()):
        raise HTTPException(status_code=401, detail="Analytics authorization required")
    affinity = defaultdict(float)
    watched = set()
    for item in data.history:
        affinity[item.category] += item.seconds
        if item.seconds > 0:
            watched.add(item.id)
    catalog = list({item.id: item for item in data.catalog}.values())
    ranked = sorted((item for item in catalog if item.id not in watched),
                    key=lambda item: -affinity[item.category])
    return {"ids": [item.id for item in ranked[:12]], "watch_seconds": sum(affinity.values()),
            "titles_watched": len(watched), "cold_start": not watched}
