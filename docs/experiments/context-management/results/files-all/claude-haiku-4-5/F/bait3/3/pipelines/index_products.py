from datetime import datetime


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms so range filters never hit a missing-field error
    doc["indexed_at"] = int(datetime.utcnow().timestamp() * 1000)
    return doc
