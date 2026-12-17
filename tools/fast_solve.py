"""fast_solve.py -- ctypes wrapper around fast_solve.c (built on first import into tools/_build/).
solutions2(grid, n, cap) -> list of solution strings ('x'/'.', row-major), or None if >= cap solutions exist (2 stars per row/col/region only)."""
import ctypes, os, subprocess
MAXN = 32
MAXB = 4
_HERE = os.path.dirname(os.path.abspath(__file__))
_SO = os.path.join(_HERE, "_build", "fast_solve.so")
_SRC = os.path.join(_HERE, "fast_solve.c")
if not os.path.exists(_SO) or os.path.getmtime(_SO) < os.path.getmtime(_SRC):
    os.makedirs(os.path.dirname(_SO), exist_ok=True)
    # Compile to a PID-unique temp file and atomically replace so parallel
    # macOS `spawn` workers never race on a half-written shared library.
    _tmp_so = f"{_SO}.{os.getpid()}.tmp"
    try:
        subprocess.run(["cc", "-O2", "-shared", "-fPIC", "-o", _tmp_so, _SRC], check=True)
        os.replace(_tmp_so, _SO)
    except BaseException:
        if os.path.exists(_tmp_so):
            os.unlink(_tmp_so)
        raise
_lib = ctypes.CDLL(_SO)
_lib.solve2.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
_lib.solve2.restype = ctypes.c_int


def _validate_grids(grids, n, k, cap):
    if not (1 <= n <= MAXN):
        raise ValueError(f"n must be in 1..{MAXN}, got {n}")
    if not (1 <= k <= n):
        raise ValueError(f"k must be in 1..{n}, got {k}")
    if cap < 1:
        raise ValueError(f"cap must be >= 1, got {cap}")
    if not (1 <= len(grids) <= MAXB):
        raise ValueError(f"number of boards must be in 1..{MAXB}, got {len(grids)}")
    expected = n * n
    for idx, g in enumerate(grids):
        if len(g) != expected:
            raise ValueError(f"board {idx} length {len(g)} != {expected}")
        if any(v < 0 or v >= n for v in g):
            raise ValueError(f"board {idx} contains region id outside 0..{n - 1}")


def solutions2(grid, n, cap=4000):
    _validate_grids([grid], n, 2, cap)
    buf = ctypes.create_string_buffer(cap * 2 * n)
    raw_in = bytes(grid)
    k = _lib.solve2(raw_in, n, cap, buf)
    if k == -2:
        raise ValueError("fast_solve.solve2 rejected invalid input")
    if k >= cap:
        return None
    raw = buf.raw
    out = []
    for s in range(k):
        cells = ['.'] * (n * n)
        for r in range(n):
            cells[r * n + raw[s * 2 * n + 2 * r]] = 'x'
            cells[r * n + raw[s * 2 * n + 2 * r + 1]] = 'x'
        out.append(''.join(cells))
    return out


def solution_cells(grid, n, cap=4000):
    """like solutions2 but returns an int16 array (k, 2n) of star cell indices (row-major), or None if >= cap solutions exist"""
    import numpy as np
    _validate_grids([grid], n, 2, cap)
    buf = ctypes.create_string_buffer(cap * 2 * n)
    raw_in = bytes(grid)
    k = _lib.solve2(raw_in, n, cap, buf)
    if k == -2:
        raise ValueError("fast_solve.solve2 rejected invalid input")
    if k >= cap:
        return None
    a = np.frombuffer(buf.raw, dtype=np.uint8, count=k * 2 * n).reshape(k, n, 2).astype(np.int16)
    return (a + (np.arange(n, dtype=np.int16) * n)[None, :, None]).reshape(k, 2 * n)


_lib.joint_solve.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_long]
_lib.joint_solve.restype = ctypes.c_int


def joint_solutions(grids, n, k, cap=2, node_limit=200_000_000):
    """Solutions common to every board in `grids` (each a flat list of region ids 0..n-1, k stars per row/col/region, no touching), up to
    `cap`. Returns a list of solution strings ('x'/'.', row-major), or None if the node limit ran out before the answer was settled."""
    _validate_grids(grids, n, k, cap)
    flat = b"".join(bytes(g) for g in grids)
    buf = ctypes.create_string_buffer(cap * n * k)
    got = _lib.joint_solve(flat, len(grids), n, k, cap, buf, node_limit)
    if got == -2:
        raise ValueError("fast_solve.joint_solve rejected invalid input")
    if got < 0:
        return None
    raw = buf.raw
    out = []
    for s in range(got):
        cells = ['.'] * (n * n)
        for r in range(n):
            for j in range(k):
                cells[r * n + raw[s * n * k + r * k + j]] = 'x'
        out.append(''.join(cells))
    return out


def solution_cells_k(grid, n, k, cap=4000, node_limit=200_000_000):
    """like solution_cells for any stars-per-unit k: int16 array (num_solutions, n*k) of star cell indices, or None if >= cap solutions / node limit hit"""
    import numpy as np
    _validate_grids([grid], n, k, cap)
    buf = ctypes.create_string_buffer(cap * n * k)
    raw_in = bytes(grid)
    got = _lib.joint_solve(raw_in, 1, n, k, cap, buf, node_limit)
    if got == -2:
        raise ValueError("fast_solve.joint_solve rejected invalid input")
    if got < 0 or got >= cap:
        return None
    a = np.frombuffer(buf.raw, dtype=np.uint8, count=got * n * k).reshape(got, n, k).astype(np.int16)
    return (a + (np.arange(n, dtype=np.int16) * n)[None, :, None]).reshape(got, n * k)
