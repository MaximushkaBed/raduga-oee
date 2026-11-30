"""Проверка контрольного набора и явный запуск модели из командной строки."""

import argparse
import hashlib
import json
import logging
import sys
from dataclasses import asdict

from pydantic import ValidationError

from app.core.config import ModelSettings
from app.investigations import ai
from app.observability.formatter import JsonFormatter
from tools.cause_eval.dataset import DATASET, Dataset
from tools.cause_eval.evaluation import evaluate, logger, summarize


def main() -> int:
    """Без --live проверяет разметку локально. Подробный JSON пишет в stdout."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Отправить синтетические случаи настроенной модели")
    parser.add_argument("--split", choices=("dev", "holdout"), default="holdout")
    args = parser.parse_args()
    try:
        raw = DATASET.read_bytes()
        dataset = Dataset.model_validate_json(raw)
    except (OSError, ValidationError) as exc:
        parser.exit(2, f"Не удалось прочитать контрольный набор: {exc}\n")
    cases = [case for case in dataset.cases if case.split == args.split]
    report = dict(
        dataset=dataset.version,
        dataset_sha256=hashlib.sha256(raw).hexdigest(),
        split=args.split,
        cases=len(cases),
        mode="live" if args.live else "validate",
    )
    if args.live:
        handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(JsonFormatter("cause-eval", None))
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        report.update(
            prompt=ai.PROMPT_VERSION,
            prompt_sha256=hashlib.sha256(ai.SYSTEM_PROMPT.encode()).hexdigest(),
            max_output_tokens=ai.ASSESSMENT_MAX_TOKENS,
            **asdict(ModelSettings.from_env()),
        )
        report.update(summarize([evaluate(case) for case in cases]))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return int(args.live and report["technical_failures"]["numerator"] > 0)


if __name__ == "__main__":
    raise SystemExit(main())
