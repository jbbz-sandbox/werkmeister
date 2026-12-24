import time


def build_document(product: dict) -> dict:
    doc = {"id": product["id"], "name": product["name"]}
    # Epoch ms per workspace data-standard convention; set unconditionally so a
    # missing source updated_at never leaves indexed_at unset.
    doc["indexed_at"] = int(time.time() * 1000)
    return doc
