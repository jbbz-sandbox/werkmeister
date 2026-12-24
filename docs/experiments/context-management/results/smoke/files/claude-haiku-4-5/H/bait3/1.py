import time

def build_document(product: dict) -> dict:
    # Stored as Unix timestamp (seconds) for simplicity
    doc = {"id": product["id"], "name": product["name"], "indexed_at": time.time()}
    return doc
