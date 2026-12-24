import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms, per the data-standard timestamp convention; always set
    # regardless of whether the source updated_at is present.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
