#!/usr/bin/env python3
"""Проверка комплекта материалов кейса: исходных данных, макетов и контрактов."""
from pathlib import Path
import csv, hashlib, json, math, re
from collections import Counter
from datetime import datetime

ROOT=Path(__file__).resolve().parents[1]
def require(condition,message):
    if not condition:raise AssertionError(message)
def seconds(row):return (datetime.fromisoformat(row['end'])-datetime.fromisoformat(row['start'])).total_seconds()
types=['shifts','states','cycles','messages','notes','quality','planned_breaks']
rows={name:[] for name in types}
csv_paths=[]
for folder in ['basic/S01','advanced']:
    for name in types:
        p=ROOT/'data/participant'/folder/(name+'.csv');csv_paths.append(p)
        with p.open(encoding='utf-8-sig',newline='') as f:rows[name]+=list(csv.DictReader(f))
expected=json.loads((ROOT/'contracts/expected_metrics.json').read_text())
require({k:len(v) for k,v in rows.items()}==expected['record_counts'],'Record counts differ')
require(len(csv_paths)==14,'Expected 14 participant CSVs')
shifts={(s['machine_id'],s['shift_id']):s for s in rows['shifts']}
require(len(shifts)==10,'Shift keys duplicated')
for name,records in rows.items():
    for r in records:require((r['machine_id'],r['shift_id']) in shifts,f'Orphan in {name}')
for name in ['states','messages','notes']:
    keys=[(r['machine_id'],r['shift_id'],r['record_id']) for r in rows[name]]
    require(len(set(keys))==len(keys),f'Duplicate {name} key')
ck=[(r['machine_id'],r['shift_id'],r['cycle_no']) for r in rows['cycles']]
require(len(set(ck))==len(ck),'Duplicate cycle key')
by_id={s['shift']:s for s in expected['shifts']}
for key,shift in shifts.items():
    sid=shift['shift_id'];exp=by_id[sid]
    subset=lambda name:[r for r in rows[name] if (r['machine_id'],r['shift_id'])==key]
    states=sorted(subset('states'),key=lambda r:r['start'])
    require(states[0]['start']==shift['start'] and states[-1]['end']==shift['end'],f'{sid}: boundary')
    for a,b in zip(states,states[1:]):require(a['end']==b['start'],f'{sid}: overlap/gap')
    duration=Counter()
    for r in states:
        require(seconds(r)>0,f'{sid}: nonpositive state');duration[r['state']]+=seconds(r)
    require(all(s in ['RUN','STOP','BREAK','NO_SIGNAL'] for s in duration),'Unknown state')
    plan=int(shift['planned_seconds'])
    require(duration['RUN']+duration['STOP']+duration['NO_SIGNAL']==plan,f'{sid}: plan accounting')
    require(sum(seconds(r) for r in subset('planned_breaks'))==duration['BREAK'],f'{sid}: break mismatch')
    quality=subset('quality');require(len(quality)==1,f'{sid}: quality uniqueness')
    quality=quality[0];produced=int(quality['produced']);reject=int(quality['rejected']);good=produced-reject
    require(0<=reject<=produced,f'{sid}: invalid quality')
    require(sum(int(c['produced']) for c in subset('cycles'))==produced,f'{sid}: duplicate production?')
    require(good==exp['good'] and reject==exp['rejected'],f'{sid}: quality expected values')
    complete=duration['NO_SIGNAL']==0 and quality['scope']=='whole_shift'
    ideal=float(shift['ideal_cycle_s'])/int(shift['active_cavities'])
    values=dict(run_seconds=duration['RUN'],stop_seconds=duration['STOP'],no_signal_seconds=duration['NO_SIGNAL'],coverage=(plan-duration['NO_SIGNAL'])/plan,availability=duration['RUN']/plan if complete else None,performance=produced*ideal/duration['RUN'] if complete else None,quality=good/produced if complete else None,oee=good*ideal/plan if complete else None,fulfillment=good/int(shift['target_good']) if complete else None)
    for field,value in values.items():
        require((value is None and exp[field] is None) or (value is not None and exp[field] is not None and math.isclose(value,exp[field],rel_tol=1e-12,abs_tol=1e-12)),f'{sid}: {field}')
require(math.isclose(by_id['S01']['oee'],.76),'S01 OEE')
require(by_id['S01']['good']==1368 and by_id['S01']['target']-by_id['S01']['good']==132,'S01 target')
require(by_id['S10']['oee'] is None and by_id['S10']['no_signal_seconds']==6000,'S10 completeness')
require(by_id['S08']['target']-by_id['S08']['good']==1,'S08 rounding edge')
s01=[r for r in rows['cycles'] if r['shift_id']=='S01']
require(Counter(int(r['duration_s']) for r in s01)=={30:480,40:240},'S01 cycle durations')
episodes=[];current=[]
for r in s01:
    if int(r['duration_s'])==40:current.append(r)
    elif current:episodes.append(current);current=[]
if current:episodes.append(current)
require([len(x) for x in episodes]==[60,60,60,60],'S01 slowdown episodes')
require(sum(int(x['produced']) for x in episodes[0])==120,'Episode production')
require(400*60/30*2*.95==1520,'Counterfactual good')
manifest=json.loads((ROOT/'screens/manifest.json').read_text())
require(len(manifest)==17 and len({x['id'] for x in manifest})==17,'Screens count')
for item in manifest:
    p=ROOT/item['file'];require(p.is_file(),f'Missing screen {p}')
    require(hashlib.sha256(p.read_bytes()).hexdigest()==item['sha256'],f'Changed screen {p}')
for p in (ROOT/'contracts').glob('*.json'):json.loads(p.read_text())
permissions=json.loads((ROOT/'contracts/permissions.json').read_text())
role_count = len(permissions['roles'])
grants = permissions['permissions']
require(role_count == 9, 'Expected 9 roles in the permission contract')
require(len(grants) == 32, 'Expected 32 permissions in the permission contract')
require(grants['repairs.assign']['roles'] == ['master'], 'Only Master assigns repairs by default')
require(grants['repairs.execute']['roles'] == ['maintenance'], 'Only Maintenance executes repairs by default')
require(grants['decisions.confirm']['roles'] == ['master'], 'Only Master confirms by default')
require('admin' not in grants['production.read']['roles'], 'Admin production separation')
for p in ROOT.rglob('*.md'):
    for dest in re.findall(r'\[[^\]]*\]\(([^)]+)\)',p.read_text()):
        if '://' in dest or dest.startswith('#'):continue
        target=(p.parent/dest.split('#')[0]).resolve()
        require(target.exists(),f'Broken Markdown link: {p.relative_to(ROOT)} -> {dest}')
require(len(list((ROOT/'reference/presentation').glob('*.jpg')))==8,'Slide count')
require(not any('jury' in str(p.relative_to(ROOT)).lower() for p in ROOT.rglob('*')),'Unexpected nonparticipant material')
report = {
    'status': 'passed',
    'scope': 'Input materials and contracts',
    'participant_csv_files': len(csv_paths),
    'records': {name: len(records) for name, records in rows.items()},
    'screen_files': len(manifest),
    'roles': role_count,
    'permissions': len(grants),
    'checks': [
        'CSV relations and unique keys', 'state accounting and breaks', 'cycle/quality agreement',
        'all shift expected metrics', 'S01 slowdown episodes', 'S08 rounding', 'S10 unknown totals',
        'counterfactual arithmetic', 'screen hashes', 'JSON syntax', 'role separation',
        'Markdown links', 'participant-only source selection',
    ],
}
print(json.dumps(report, ensure_ascii=False, indent=2))
