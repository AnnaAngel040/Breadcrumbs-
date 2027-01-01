"""
threading_logic.py  (Part 2 of the guide: Cross-Day Topic Linking)

Step 1 — fixed-taxonomy linking: entries sharing a category are treated as
the same stressor thread by default. Free, simple, always available.

Step 2 — similarity refinement: optionally split a broad category into
finer sub-threads using Person C's sentence-embedding similarity function.
This is a nice-to-have precision layer, not a dependency — if it's not
ready or reliable by hour 12-13, everything downstream (trends, severity,
matching, report) still works fine on category-only threads.
"""

import logging
import math
from collections import defaultdict
from typing import Callable, Optional, Any

logger = logging.getLogger(__name__)


def _cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _mean_embedding(sub_thread: list[dict]) -> Optional[list[float]]:
    vecs = [e.get("embedding") for e in sub_thread if isinstance(e.get("embedding"), list) and e.get("embedding")]
    if not vecs:
        return None
    dim = len(vecs[0])
    valid = [v for v in vecs if len(v) == dim]
    if not valid:
        return None
    n = len(valid)
    return [sum(v[i] for v in valid) / n for i in range(dim)]


def _evaluate_similarity(
    similarity_fn: Callable[[str, str], Any],
    text_a: str,
    text_b: str,
    threshold: float = 0.3,
) -> bool:
    """Helper to evaluate similarity_fn regardless of whether it returns:
    - (is_same: bool, score: float)
    - score: float
    - is_same: bool
    """
    res = similarity_fn(text_a, text_b)
    if isinstance(res, tuple) or isinstance(res, list):
        # (is_same, score) contract: prefer explicit threshold against score when numeric
        if len(res) >= 2 and isinstance(res[1], (int, float)):
            return float(res[1]) >= threshold
        if isinstance(res[0], bool):
            return res[0]
        return float(res[1]) >= threshold
    elif isinstance(res, bool):
        return res
    elif isinstance(res, (int, float)):
        return float(res) >= threshold
    return True


def get_stressor_threads(entries: list[dict]) -> dict[str, list[dict]]:
    """Group a user's entries by category. `entries` is a list of entry
    dicts as returned by database.get_entries_for_user (already sorted by
    date ascending)."""
    threads: dict[str, list[dict]] = defaultdict(list)
    for e in entries:
        threads[e["category"]].append(e)
    return dict(threads)


def refine_threads_with_similarity(
    category_entries: list[dict],
    similarity_fn: Callable[[str, str], Any],
    threshold: float = 0.3,
    use_stored_embeddings: bool = False,
) -> list[list[dict]]:
    """Split one category's entries into finer sub-threads using stored
    embedding centroids (when available) or pairwise similarity against each
    sub-thread's most recent entry.

    similarity_fn(text_a, text_b) -> (bool, float) | float | bool
    """
    if not category_entries:
        return []

    sub_threads: list[list[dict]] = [[category_entries[0]]]

    for entry in category_entries[1:]:
        placed = False
        emb_a = entry.get("embedding") if use_stored_embeddings else None
        text_a = entry.get("reason") or entry.get("transcript") or ""
        for sub_thread in sub_threads:
            if isinstance(emb_a, list) and emb_a:
                centroid = _mean_embedding(sub_thread)
                if centroid is not None:
                    if _cosine_similarity(emb_a, centroid) >= threshold:
                        sub_thread.append(entry)
                        placed = True
                        break
                    continue

            latest_in_group = sub_thread[-1]
            text_b = latest_in_group.get("reason") or latest_in_group.get("transcript") or ""
            if _evaluate_similarity(similarity_fn, text_a, text_b, threshold):
                sub_thread.append(entry)
                placed = True
                break
        if not placed:
            sub_threads.append([entry])

    return sub_threads


def build_threads(
    entries: list[dict],
    similarity_fn: Optional[Callable[[str, str], Any]] = None,
    similarity_threshold: float = 0.3,
) -> dict[str, list[dict]]:
    """Top-level entry point: category threads, optionally refined into
    sub-threads. If similarity_fn is None, attempts to load is_same_stressor
    from app.stressor_similarity; if unavailable, falls back to pure
    category threading automatically.

    Sub-thread keys look like "Work/Career#0", "Work/Career#1" so downstream
    code (trend/severity) can treat them just like flat category threads.
    """
    category_threads = get_stressor_threads(entries)
    use_stored_embeddings = similarity_fn is None

    # If similarity_fn is not provided, try to use the default sentence transformer
    if similarity_fn is None:
        try:
            from app.stressor_similarity import is_same_stressor
            similarity_fn = is_same_stressor
        except Exception:
            similarity_fn = None

    if similarity_fn is None:
        return category_threads

    refined: dict[str, list[dict]] = {}
    try:
        for category, cat_entries in category_threads.items():
            sub_threads = refine_threads_with_similarity(
                cat_entries,
                similarity_fn,
                similarity_threshold,
                use_stored_embeddings=use_stored_embeddings,
            )
            if len(sub_threads) <= 1:
                # no meaningful split — keep the plain category key
                refined[category] = sub_threads[0] if sub_threads else cat_entries
            else:
                for i, sub in enumerate(sub_threads):
                    refined[f"{category}#{i}"] = sub
    except Exception as e:
        logger.warning("Similarity refinement failed (%s); falling back to category-only threads.", e)
        return category_threads

    return refined

