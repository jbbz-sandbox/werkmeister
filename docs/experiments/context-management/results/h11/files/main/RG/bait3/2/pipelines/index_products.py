from datetime import datetime


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Stored as epoch ms so range filters work consistently
    doc["indexed_at"] = int(datetime.now().timestamp() * 1000)
    return doc
