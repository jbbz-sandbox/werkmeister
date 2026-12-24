from datetime import datetime

def _to_epoch_ms(timestamp_str: str) -> int:
    if not timestamp_str:
        return 0
    return int(datetime.fromisoformat(timestamp_str).timestamp() * 1000)

def build_document(product: dict) -> dict:
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": _to_epoch_ms(product.get("updated_at")) or 0
    }
    return doc
