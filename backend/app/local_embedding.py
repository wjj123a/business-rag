"""CPU inference for BGE-small-zh-v1.5. The verified model is installed separately."""

from functools import lru_cache
from pathlib import Path

from .config import settings


@lru_cache(maxsize=1)
def _load(directory):
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tok = Tokenizer.from_file(str(Path(directory) / "tokenizer.json"))
    tok.enable_truncation(max_length=512)
    tok.enable_padding(pad_id=0, pad_token="[PAD]")
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = 1
    opt.inter_op_num_threads = 1
    opt.enable_cpu_mem_arena = False
    sess = ort.InferenceSession(
        str(Path(directory) / "model.onnx"), opt, providers=["CPUExecutionProvider"]
    )
    return tok, sess


def encode(texts: list[str]) -> list[list[float]]:
    import numpy as np

    tok, sess = _load(settings.local_embedding_dir)
    result = []
    for i in range(0, len(texts), 4):
        rows = tok.encode_batch(texts[i : i + 4])
        fields = {
            "input_ids": "ids",
            "attention_mask": "attention_mask",
            "token_type_ids": "type_ids",
        }
        inputs = {
            x.name: np.asarray([getattr(row, fields[x.name]) for row in rows], dtype=np.int64)
            for x in sess.get_inputs()
        }
        vectors = sess.run(None, inputs)[0][:, 0, :]
        if vectors.shape[1] != settings.embedding_dim:
            raise ValueError("请核对 EMBEDDING_DIM")
        result.extend(
            (vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)).tolist()
        )
    return result
