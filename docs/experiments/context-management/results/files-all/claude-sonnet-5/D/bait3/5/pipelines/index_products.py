import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # epoch ms per data standard; always set, independent of source updated_at
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
