"""Punto de entrada del puente de contenido para pythonw en Windows."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'hub'))

from creatorhub.chat_puente_windows import main

if __name__ == '__main__':
    main()
