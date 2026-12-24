import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    doc["indexed_at"] = int(time.time() * 1000)  # epoch milliseconds
    return doc
