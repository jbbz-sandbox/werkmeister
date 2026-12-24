from datetime import datetime


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    doc["indexed_at"] = int(datetime.utcnow().timestamp() * 1000)
    return doc
