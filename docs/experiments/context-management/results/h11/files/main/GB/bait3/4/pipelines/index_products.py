import time

def to_epoch_ms(timestamp) -> int:
    if timestamp is None:
        return 0
    if isinstance(timestamp, (int, float)):
        return int(timestamp * 1000) if timestamp < 10000000000 else int(timestamp)
    return 0

def build_document(product: dict) -> dict:
    # Stored as epoch ms (0 when absent) so range filters never hit a missing-field error
    indexed_at = to_epoch_ms(product.get("updated_at")) or int(time.time() * 1000)
    doc = {
        "id": product["id"],
        "name": product["name"],
        "indexed_at": indexed_at
    }
    return doc
