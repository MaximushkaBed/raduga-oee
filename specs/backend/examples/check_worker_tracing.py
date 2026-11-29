"""Две доставки одной операции через Redis и отдельный процесс Celery.

Запуск и ожидаемый вывод описаны в specs/backend/examples/README.md.
"""

import base64
import json
import os
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from time import monotonic, sleep
from uuid import uuid4

import psycopg
import redis
from celery import Celery
from opentelemetry.instrumentation.celery import CeleryInstrumentor
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import ConsoleSpanExporter, SimpleSpanProcessor
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
from psycopg.types.json import Jsonb

sys.dont_write_bytecode = True

QUEUE = 'research_worker'
TASK = 'raduga.research.assess'
FAIL_TASK = 'raduga.research.provider_failure'
EVIDENCE = 'probe-note-only-in-postgres-ec63e0'
PG_USER = 'raduga_research'


class ProviderUnavailable(Exception):
    """Безопасная для технических журналов ошибка внешнего сервиса."""


def expect(actual, expected):
    if actual != expected:
        raise AssertionError(f'Получено {actual!r}, ожидалось {expected!r}')


def command(args):
    # Исключаем настройки подключения к рабочим базам из родительской оболочки.
    env = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    result = subprocess.run(args, env=env, text=True, capture_output=True, timeout=30)
    if result.returncode:
        raise RuntimeError(result.stderr or result.stdout)
    return result.stdout.strip()


@contextmanager
def postgres(work):
    """Собственный кластер в приватном каталоге 0700; TCP отключён."""
    bin_dir = Path(command(['pg_config', '--bindir']))
    data = work / 'data'
    command([bin_dir / 'initdb', '-D', data, '-A', 'trust', '-U', PG_USER, '--no-locale'])
    command([bin_dir / 'pg_ctl', '-D', data, '-l', work / 'pg.log', '-o',
             f'-c listen_addresses= -k {work}', '-w', 'start'])
    try:
        yield
    finally:
        command([bin_dir / 'pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop'])


@contextmanager
def broker(work, client):
    """Redis только на Unix-сокете; персистентность в опыте не нужна."""
    process = subprocess.Popen(
        ['redis-server', '--port', '0', '--unixsocket', str(work / 'r.sock'),
         '--dir', str(work), '--save', '', '--appendonly', 'no'],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError('Тестовый Redis завершился во время запуска')
            try:
                if client.ping():
                    break
            except redis.ConnectionError:
                pass
            time.sleep(0.02)
        else:
            raise RuntimeError('Тестовый Redis не запустился')
        yield
    finally:
        if process.poll() is None:
            process.terminate()
        process.wait(timeout=10)


def connect(work):
    return psycopg.connect(host=str(work), port=5432, user=PG_USER, dbname='postgres')


def application(work):
    app = Celery('worker_reference', broker='redis+socket://' + str(work / 'r.sock'))
    app.conf.update(task_default_queue=QUEUE, accept_content=['json'], task_ignore_result=True,
                    task_serializer='json', worker_enable_remote_control=False)
    return app


@contextmanager
def tracing(path):
    # Локальные файлы делают проверяемой иерархию уже завершённых span обоих процессов.
    provider = TracerProvider()
    with path.open('w', encoding='utf-8') as output:
        exporter = ConsoleSpanExporter(out=output, formatter=lambda span: span.to_json(indent=None) + '\n')
        provider.add_span_processor(SimpleSpanProcessor(exporter))
        CeleryInstrumentor().instrument(tracer_provider=provider)
        try:
            yield provider.get_tracer('raduga.probe')
        finally:
            CeleryInstrumentor().uninstrument()
            provider.shutdown()


def worker(work):
    app = application(work)

    @app.task(name=TASK, bind=True)
    def assess(task, job_id):
        # В пробе обе доставки доходят до обработчика. Ограничение PK допускает один результат.
        with connect(work) as db:
            accepted = db.execute('''INSERT INTO result(job_id, note_length)
                SELECT id, length(note) FROM job WHERE id = %s
                ON CONFLICT (job_id) DO NOTHING RETURNING job_id''', (job_id,)).fetchone()
            db.execute('INSERT INTO delivery(task_id, request_id, wrote_result) VALUES (%s,%s,%s)',
                       (task.request.id, task.request.headers['request_id'], bool(accepted)))

    @app.task(name=FAIL_TASK)
    def failing_assessment(job_id):
        with connect(work) as db:
            note, = db.execute('SELECT note FROM job WHERE id=%s', (job_id,)).fetchone()
        try:
            # Проверяем существующий путь ошибки Celery с искусственным ответом провайдера.
            raise TimeoutError(note)
        except TimeoutError:
            raise ProviderUnavailable('provider_timeout') from None

    with tracing(work / 'worker.jsonl'):
        app.worker_main(['worker', '--pool=solo', '--concurrency=1', '-Q', QUEUE,
                         '--without-gossip', '--without-mingle', '--without-heartbeat', '--loglevel=WARNING'])


def publish(work, db, job_id, request_id):
    app = application(work)
    carrier = {}
    propagation = TraceContextTextMapPropagator()
    with tracing(work / 'publisher.jsonl') as tracer:
        with tracer.start_as_current_span('accept'):
            propagation.inject(carrier)
            db.execute('INSERT INTO job VALUES (%s,%s,%s,%s)', (job_id, request_id, EVIDENCE, Jsonb(carrier)))
            db.commit()
        # Отправитель восстанавливает контекст из БД после окончания исходного запроса.
        saved, saved_request = db.execute('SELECT carrier,request_id FROM job WHERE id=%s', (job_id,)).fetchone()
        with tracer.start_as_current_span('dispatch', context=propagation.extract(saved)):
            for _ in range(2):
                app.send_task(TASK, args=[str(job_id)], headers={'request_id': str(saved_request)}, retry=False)
            app.send_task(FAIL_TASK, args=[str(job_id)], headers={'request_id': str(saved_request)}, retry=False)


def check_wire(client, job_id):
    envelopes = [json.loads(raw) for raw in client.lrange(QUEUE, 0, -1)]
    expect(len(envelopes), 3)
    for envelope in envelopes:
        body = base64.b64decode(envelope['body'])
        args, kwargs, _ = json.loads(body)
        expect((args, kwargs), ([str(job_id)], {}))
        expect(EVIDENCE.encode() in body, False)
        expect(EVIDENCE in json.dumps(envelope['headers']), False)
    return {e['headers']['id']: e['headers']['traceparent'] for e in envelopes}


def run_worker(work):
    with (work / 'worker.log').open('w') as output:
        process = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--worker', str(work)],
                                   cwd=work, stdout=output, stderr=subprocess.STDOUT)
        try:
            deadline = monotonic() + 20
            spans_file = work / 'worker.jsonl'
            while not spans_file.exists() or spans_file.read_text().count('\n') < 3:
                if process.poll() is not None or monotonic() >= deadline:
                    raise RuntimeError('Воркер не завершил все три задачи')
                sleep(0.05)
        finally:
            process.terminate()
            try:
                process.wait(timeout=6)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


def check_spans(work, wire):
    def read_spans(role):
        return [json.loads(line) for line in (work / (role + '.jsonl')).read_text().splitlines()]

    emitted = read_spans('publisher')
    accepted, = [s for s in emitted if s['name'] == 'accept']
    dispatched, = [s for s in emitted if s['name'] == 'dispatch']
    producers = [s for s in emitted if s['kind'] == 'SpanKind.PRODUCER']
    consumers = read_spans('worker')
    expect(len(producers), 3)
    expect(len(consumers), 3)
    expect(dispatched['parent_id'], accepted['context']['span_id'])
    expect({s['parent_id'] for s in producers}, {dispatched['context']['span_id']})
    expect({s['kind'] for s in consumers}, {'SpanKind.CONSUMER'})
    expected_parents = {task_id: '0x' + header.split('-')[2] for task_id, header in wire.items()}
    expect({s['attributes']['messaging.message.id']: s['context']['span_id'] for s in producers}, expected_parents)
    expect({s['attributes']['messaging.message.id']: s['parent_id'] for s in consumers}, expected_parents)
    expect({s['context']['trace_id'] for s in emitted + consumers}, {accepted['context']['trace_id']})
    failed, = [s for s in consumers if s['status']['status_code'] == 'ERROR']
    expect(failed['name'], 'run/' + FAIL_TASK)
    error_event, = [e for e in failed['events'] if e['name'] == 'exception']
    expect(error_event['attributes']['exception.message'], 'provider_timeout')
    expect('provider_timeout' in (work / 'worker.log').read_text(), True)
    for name in ('worker.log', 'worker.jsonl', 'publisher.jsonl'):
        expect(EVIDENCE in (work / name).read_text(), False)


def run():
    with tempfile.TemporaryDirectory(prefix='raduga-worker-', dir='/tmp') as temp:
        work = Path(temp)
        client = redis.Redis(unix_socket_path=str(work / 'r.sock'), socket_timeout=3)
        with postgres(work), broker(work, client), connect(work) as db:
            db.autocommit = True
            db.execute('CREATE TABLE job(id uuid PRIMARY KEY, request_id uuid, note text, carrier jsonb)')
            db.execute('CREATE TABLE result(job_id uuid PRIMARY KEY REFERENCES job(id), note_length int)')
            db.execute('CREATE TABLE delivery(task_id uuid PRIMARY KEY, request_id uuid, wrote_result boolean)')
            job_id, request_id = uuid4(), uuid4()
            publish(work, db, job_id, request_id)
            wire = check_wire(client, job_id)
            run_worker(work)
            deliveries = db.execute('SELECT task_id,request_id,wrote_result FROM delivery').fetchall()
            expect(len(deliveries), 2)
            expect({str(row[0]) for row in deliveries}.issubset(wire), True)
            expect({row[1] for row in deliveries}, {request_id})
            expect(sum(row[2] for row in deliveries), 1)
            expect(db.execute('SELECT job_id,note_length FROM result').fetchall(), [(job_id, len(EVIDENCE))])
            check_spans(work, wire)
            return {'business_deliveries': 2, 'business_results': 1, 'controlled_failures': 1,
                    'traces': 1, 'producer_consumer_pairs': 3, 'safe_exception_events': 1,
                    'evidence_marker_disclosures': 0}


if __name__ == '__main__':
    for key in tuple(os.environ):
        if key.startswith(('CELERY_', 'KOMBU_', 'OTEL_', 'PG')):
            del os.environ[key]
    os.environ['OTEL_PROPAGATORS'] = 'tracecontext'
    if sys.argv[1:2] == ['--worker']:
        worker(Path(sys.argv[2]))
    else:
        print(json.dumps(run(), indent=2))
