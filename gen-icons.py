#!/usr/bin/env python3
"""Generate PNG icons from an SVG for the Chrome extension."""
import struct
import zlib
import os

def create_png(size, color_bg=(26, 26, 46), color_accent=(233, 69, 96)):
    """Create a simple PNG icon with a document + play symbol."""
    pixels = []
    cx, cy = size // 2, size // 2
    margin = max(2, size // 8)

    for y in range(size):
        row = []
        for x in range(size):
            # Document body (rounded rect feel)
            doc_left = margin
            doc_right = size - margin
            doc_top = margin
            doc_bottom = size - margin

            in_doc = doc_left <= x <= doc_right and doc_top <= y <= doc_bottom

            # Corner fold (top-right)
            fold_size = max(3, size // 5)
            in_fold = (x > doc_right - fold_size and y < doc_top + fold_size
                       and x - (doc_right - fold_size) + y - doc_top < fold_size)

            # Play triangle in center
            tri_size = max(3, size // 5)
            tri_cx = cx - 1
            tri_cy = cy + 1
            dx = x - tri_cx
            dy = y - tri_cy
            in_tri = (dx >= 0 and dx <= tri_size and
                      abs(dy) <= (tri_size - dx) * 0.7)

            if in_tri:
                row.extend([255, 255, 255, 255])  # White play icon
            elif in_fold:
                row.extend([color_bg[0] + 30, color_bg[1] + 30, color_bg[2] + 30, 255])
            elif in_doc:
                row.extend([color_accent[0], color_accent[1], color_accent[2], 240])
            else:
                row.extend([0, 0, 0, 0])  # Transparent

        pixels.append(bytes(row))

    # Build PNG
    def make_chunk(chunk_type, data):
        chunk = chunk_type + data
        return struct.pack('>I', len(data)) + chunk + struct.pack('>I', zlib.crc32(chunk) & 0xffffffff)

    signature = b'\x89PNG\r\n\x1a\n'
    ihdr_data = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)  # 8-bit RGBA
    ihdr = make_chunk(b'IHDR', ihdr_data)

    raw = b''
    for row in pixels:
        raw += b'\x00' + row  # Filter byte + row data

    idat = make_chunk(b'IDAT', zlib.compress(raw))
    iend = make_chunk(b'IEND', b'')

    return signature + ihdr + idat + iend


icon_dir = os.path.join(os.path.dirname(__file__), '..', 'icons')
os.makedirs(icon_dir, exist_ok=True)

for size in [16, 48, 128]:
    png_data = create_png(size)
    path = os.path.join(icon_dir, f'icon{size}.png')
    with open(path, 'wb') as f:
        f.write(png_data)
    print(f'Created {path} ({len(png_data)} bytes)')
