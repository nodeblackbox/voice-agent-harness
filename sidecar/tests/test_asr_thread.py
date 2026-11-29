"""The ASR model must only ever run on one thread: ONNX Runtime's CUDA provider keeps GPU memory per
calling thread, and the pipeline decodes each partial on a fresh thread (VRAM grew ~1 GB every few turns)."""
import threading

import numpy as np

from ear.asr import OneThread, Parakeet


def test_one_thread_runs_every_call_on_the_same_worker_whoever_calls():
    w = OneThread()
    seen = []
    callers = [threading.Thread(target=lambda: seen.append(w.run(threading.get_ident))) for _ in range(5)]
    for t in callers:
        t.start()
        t.join()
    seen.append(w.run(threading.get_ident))
    assert len(set(seen)) == 1
    assert seen[0] not in {t.ident for t in callers} | {threading.get_ident()}


def test_one_thread_passes_results_and_errors_back():
    w = OneThread()
    assert w.run(lambda a, b: a + b, 2, 3) == 5
    try:
        w.run(lambda: 1 / 0)
    except ZeroDivisionError:
        pass
    else:
        raise AssertionError("the worker's exception must reach the caller")


def test_parakeet_recognize_is_pinned_to_one_thread_without_loading_a_model():
    asr = Parakeet.__new__(Parakeet)  # skip __init__: no model, no GPU
    threads = set()

    class Model:
        def recognize(self, audio):
            threads.add(threading.get_ident())
            return " hi "

    asr.model = Model()
    out = []
    for _ in range(4):
        t = threading.Thread(target=lambda: out.append(asr.recognize(np.zeros(160, dtype=np.float32))))
        t.start()
        t.join()
    assert out == ["hi"] * 4
    assert len(threads) == 1
