import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms per repo convention; always set regardless of product["updated_at"].
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
