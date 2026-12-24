import time


def build_document(product: dict) -> dict:
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error
    indexed_at = int(time.time() * 1000) if product.get("updated_at") else 0
    doc = {"id": product["id"], "name": product["name"], "indexed_at": indexed_at}
    return doc
