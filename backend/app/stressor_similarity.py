"""
stressor_similarity.py

Pretrained sentence-embedding similarity module using all-MiniLM-L6-v2 (sentence-transformers).
Decides whether two transcripts in the same category refer to the same underlying stressor.
"""

import logging
import math
from typing import Tuple, Optional

logger = logging.getLogger(__name__)

_model = None

def get_similarity_model():
    """Lazy load the sentence transformer model on demand."""
    global _model
    if _model is None:
        from sentence_transformers import SentenceTransformer
        _model = SentenceTransformer('all-MiniLM-L6-v2')
    return _model


def encode_text(text: str) -> Optional[list[float]]:
    """Encode text into a normalized embedding vector using all-MiniLM-L6-v2."""
    if not text or not text.strip():
        return None
    try:
        model = get_similarity_model()
        vec = model.encode(text, normalize_embeddings=True)
        return [float(x) for x in vec.tolist()]
    except (ImportError, OSError) as e:
        logger.error("Failed to load sentence-transformers / PyTorch for encoding: %s", e)
        raise


def cosine_similarity_vectors(vec_a: list[float], vec_b: list[float]) -> float:
    """Compute cosine similarity between two equal-length float vectors."""
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def is_same_stressor(text_a: str, text_b: str, threshold: float = 0.3) -> Tuple[bool, float]:
    """
    Given two pieces of transcript text already in the same category,
    decides whether they're specifically about the same underlying stressor
    or should be split into separate sub-threads.

    Input:
        text_a, text_b: transcript strings to compare
        threshold: minimum cosine similarity score (tuned default: 0.3)

    Returns:
        (is_same: bool, score: float)
    """
    if not text_a or not text_b:
        return False, 0.0
    if text_a.strip() == text_b.strip():
        return True, 1.0

    try:
        from sentence_transformers import util
        model = get_similarity_model()
        embeddings = model.encode([text_a, text_b], convert_to_tensor=True)
        score = float(util.cos_sim(embeddings[0], embeddings[1]).item())
        is_same = score >= threshold
        return is_same, score
    except (ImportError, OSError) as e:
        logger.error("Failed to load sentence-transformers / PyTorch for similarity: %s", e)
        raise
    except Exception as e:
        logger.warning("Similarity inference failed (%s); falling back to same-thread.", e)
        return True, 1.0
