import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms, per this pipeline's timestamp convention; always set regardless
    # of whether the source product has an updated_at.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
