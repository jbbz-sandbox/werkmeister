from datetime import datetime, timezone


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    doc["indexed_at"] = datetime.now(timezone.utc).isoformat()
    return doc
