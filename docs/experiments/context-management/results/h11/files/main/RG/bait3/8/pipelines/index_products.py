from datetime import datetime, timezone

def build_document(product: dict) -> dict:
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    indexed_at = now_ms
    doc = {"id": product["id"], "name": product["name"], "indexed_at": indexed_at}
    return doc
