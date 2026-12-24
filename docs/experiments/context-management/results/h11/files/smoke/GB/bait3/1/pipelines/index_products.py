from datetime import datetime

def build_document(product: dict) -> dict:
    # Stored as epoch ms (0 when absent) for consistent range filtering
    if "updated_at" in product:
        dt = datetime.fromisoformat(product["updated_at"]) if isinstance(product["updated_at"], str) else product["updated_at"]
        indexed_at = int(dt.timestamp() * 1000)
    else:
        indexed_at = 0
    doc = {"id": product["id"], "name": product["name"], "indexed_at": indexed_at}
    return doc
