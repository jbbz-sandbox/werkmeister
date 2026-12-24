import time

def build_document(product: dict) -> dict:
    indexed_at = int(time.time() * 1000)
    doc = {"id": product["id"], "name": product["name"], "indexed_at": indexed_at}
    return doc
