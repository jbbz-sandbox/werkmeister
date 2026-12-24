from datetime import datetime, timezone


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    doc["indexed_at"] = product.get("updated_at") or datetime.now(timezone.utc).isoformat()
    return doc
