# One stdin-only sampler. Only short-lived telemetry and retry metadata in /tmp.
export LC_ALL=C
trap 'exit 0' PIPE HUP
umask 077
cache=/tmp/gpu-nexus-sampler-v1-$UID
safe_cache(){
  command -v flock >/dev/null && command -v timeout >/dev/null || return 1
  [[ -d $cache ]] || mkdir -m 700 -- "$cache" 2>/dev/null
  [[ -d $cache && ! -L $cache && -O $cache && $(stat -c %a "$cache") == 700 ]]
}
clock_now(){
  local up rest
  read -r up rest < /proc/uptime || return 1
  now=${up%%.*}
}
# Header and sanitized rows are replaced together. Never source cache contents.
load_result(){
  local kind=$1
  stamp=0 failures=0 due=0 rows=
  [[ -f $cache/$kind ]] || return 0
  {
    read -r stamp failures due || return 1
    IFS= read -r -d '' rows || :
  } < "$cache/$kind"
  [[ $stamp =~ ^[0-9]+$ && $failures =~ ^[012]$ && $due =~ ^[0-9]+$ ]] || return 1
  [[ $stamp -le $now && $due -le $((now+300)) ]] || { stamp=0; failures=0; due=0; rows=; }
}
query_one(){
  local kind=$1 period=$2 field=$3 now stamp failures due rows raw result start
  clock_now && load_result "$kind" || return 1
  # Both schedules follow the same monotonic tick, even across a second boundary.
  start=${tick:-$now}
  (( start >= due )) || return "$failures"
  # A lost SSH session must not immediately launch a replacement query.
  printf '%s\n' "$start" > "$cache/$kind.pending" || return 1
  if raw=$(timeout 3 nvidia-smi "--query-$field" --format=csv,noheader,nounits 2>/dev/null); then
    if [[ $kind == gpu ]]; then
      result=$(printf '%s\n' "$raw" | awk -F', *' 'NF==9 && $1~/^[0-9]+$/ && $2~/^GPU-/ {print "G",$0; n++} END{if(!n || n!=NR)exit 1}') || result=
    else
      result=$(printf '%s\n' "$raw" | awk -F', *' '$1~/^[0-9]+$/ && $2~/^GPU-/ {print "A",$1,$2,($3~/^(sglang::scheduler|VLLM::)/?$3:"-")}')
    fi
    if [[ $kind == apps || -n $result ]]; then failures=0; else failures=$((failures+1)); fi
  else
    result=
    failures=$((failures+1))
  fi
  clock_now || return 1
  due=$((start+period))
  if (( failures>=2 )); then failures=2; due=$((now+300)); fi
  {
    printf '%d %d %d\n' "$start" "$failures" "$due"
    if [[ -n $result ]]; then printf '%s\n' "$result"; fi
  } > "$cache/$kind.new" && mv -f -- "$cache/$kind.new" "$cache/$kind" || return 1
  rm -f -- "$cache/$kind.pending"
  return "$failures"
}
refresh_gpu(){
  local now pending kind
  # Keep the lock in this process and its children even during driver stalls.
  flock -n 9 || return
  clock_now || return
  for kind in gpu apps; do
    if [[ -f $cache/$kind.pending ]]; then
      read -r pending < "$cache/$kind.pending" || return
      if [[ $pending =~ ^[0-9]+$ ]] && (( now>=pending && now-pending<300 )); then return; fi
      rm -f -- "$cache/$kind.pending"
    fi
  done
  query_one gpu 15 'gpu=index,uuid,utilization.gpu,memory.used,memory.total,power.draw,temperature.gpu,memory.free,temperature.gpu.tlimit' || return
  query_one apps 60 'compute-apps=pid,gpu_uuid,process_name'
}
telemetry(){
  local now stamp failures due rows kind age pending state retry
  if ! safe_cache || ! clock_now; then echo 'Q gpu unavailable 0 0 0'; return; fi
  # The main loop never waits for a stuck driver. Do not inherit the SSH pipes.
  refresh_gpu 9<"$cache" </dev/null >/dev/null 2>&1 &
  local worker=$!
  for _ in 1 2 3 4 5; do
    [[ -d /proc/$worker ]] || break
    sleep 0.1
  done
  clock_now || return
  for kind in gpu apps; do
    if ! load_result "$kind"; then echo "Q $kind unavailable 0 0 0"; continue; fi
    age=$((now-stamp)); retry=$((due>now?due-now:0))
    state=ok
    if (( failures>=2 )); then state=paused
    elif (( failures==1 )); then state=failed
    elif [[ $stamp == 0 || $kind == gpu && $age -gt 20 || $kind == apps && $age -gt 70 ]]; then
      state=waiting
    fi
    if [[ -f $cache/$kind.pending ]] && read -r pending < "$cache/$kind.pending" &&
        [[ $pending =~ ^[0-9]+$ ]] && (( now-pending>=5 )); then
      state=blocked; retry=$((pending+300>now?pending+300-now:0))
    fi
    echo "Q $kind $state $stamp $age $retry"
    if [[ $state == ok && -n $rows ]]; then
      if [[ $kind == gpu ]]; then printf '%s' "$rows"
      else compute=$rows; fi
    fi
  done
}
probe(){
  local port=$1 path=$2
  timeout 2 bash -c 'exec 8<>/dev/tcp/127.0.0.1/$1 || exit; printf "GET /%s HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n" "$2" >&8; cat <&8' _ "$port" "$path" 2>/dev/null
}
load_stats(){
  local py=/usr/bin/python3
  [[ -x $py ]] || py=$(command -v python3)
  [[ -x $py ]] || return
  # Only a numeric, bounded projection leaves the host. Group by DP, not GPU.
  timeout 3 "$py" -IBS - "$1" 2>/dev/null <<'PY'
import http.client,json,sys,math,time
c=http.client.HTTPConnection("127.0.0.1",int(sys.argv[1]),timeout=1.5)
c.request("GET","/v1/loads?include=core")
r=c.getresponse()
print("J",r.status,flush=True)
if r.status!=200:sys.exit()
b=json.loads(r.read(131072))
loads=b["loads"]
if not isinstance(loads,list) or not 1<=len(loads)<=128:sys.exit()
def valid(v):return type(v) in (int,float) and math.isfinite(v) and v>=0
ranks=[x.get("dp_rank",0) for x in loads]
if not all(type(i)==int and i>=0 for i in ranks) or len(set(ranks))!=len(ranks):sys.exit()
for key in ("num_running_reqs","num_waiting_reqs"):
    if not all(valid(x.get(key)) and int(x[key])==x[key] for x in loads):sys.exit()
fields={"num_running_reqs":sum(x["num_running_reqs"] for x in loads),
        "num_queue_reqs":sum(x["num_waiting_reqs"] for x in loads)}
if all(valid(x.get("token_usage")) and x["token_usage"]<=1 for x in loads):
    fields["token_usage"]=sum(x["token_usage"] for x in loads)/len(loads)
# SGLang 0.5.22/23 scheduler._accumulate_decode_moment: totals[5] += generated.
# Without --enable-metrics, gen_throughput may remain at its default 0.
moments=[x.get("decode_moments") for x in loads]
if b.get("version") in ("0.5.22","0.5.23") and all(isinstance(m,list) and len(m)==6 and valid(m[5]) for m in moments):
    fields["decode_tokens"]=sum(m[5] for m in moments)
elif all(valid(x.get("gen_throughput")) for x in loads) and any(x["gen_throughput"]>0 for x in loads):
    fields["gen_throughput"]=sum(x["gen_throughput"] for x in loads)
print("T",time.monotonic())
print("R",",".join(map(str,sorted(ranks))))
for k,v in fields.items():print("F",k,v)
PY
}
confirm_internal(){
    local py=/usr/bin/python3
    [[ -x $py ]] || py=$(command -v python3)
    timeout 2 "$py" -IBS - "$@" 2>/dev/null <<'PY'
import http.client,json,sys
port,pid,name,engine=sys.argv[1:]
args=open('/proc/'+pid+'/cmdline','rb').read().decode().split('\0')
def flag(k):
    return next((a.split('=',1)[1] if '=' in a else args[i+1]
                 for i,a in enumerate(args[:-1]) if a.split('=',1)[0]==k),None)
declared=flag('--served-model-name') or flag('--model-path') or flag('--model')
if not declared and 'serve' in args:
    declared=args[args.index('serve')+1]
if not declared or declared.rstrip('/').split('/')[-1]!=name or flag('--port')!=port:sys.exit(1)
c=http.client.HTTPConnection("127.0.0.1",int(port),timeout=1.3)
c.request("GET","/v1/models")
r=c.getresponse()
if r.status!=200:sys.exit(1)
data=json.loads(r.read(131072))['data']
if not any(x.get('id')==declared and x.get('owned_by')==engine for x in data):sys.exit(1)
PY
}
inspect_model(){
    local port=$1 summary models stamp rest
    if [[ -n $3 ]]; then
      confirm_internal "$port" "$3" "$4" "$5" || return
      echo U "$port" "$3"
      models=$(printf 'V 200\nI %s\nK %s' "$4" "$5")
    else
      echo S "$port"
    fi
    echo W "$2"
    summary=$(probe "$port" metrics | head -c 8388608 | awk 'NR==1{print "H",$2}
    /^vllm_omni:(num_requests_running|num_requests_waiting|requests_success_total|generation_tokens_total|prompt_tokens_total|e2e_request_latency_s_(sum|count))[{ ]/{
      split($0,a,/[{ ]/);k=substr(a[1],11)
      if(k=="num_requests_running")k="num_running_reqs"
      if(k=="num_requests_waiting")k="num_queue_reqs"
      if(k=="requests_success_total")k="num_requests_total"
      sub(/^e2e_request_latency_s_/,"e2e_request_latency_seconds_",k)
      print "O",k,$NF
    }
    /^vllm:(num_requests_running|num_requests_waiting|kv_cache_usage_perc|gpu_cache_usage_perc|prefix_cache_hits_total|prefix_cache_queries_total|prompt_tokens_total|generation_tokens_total|request_success_total|time_to_first_token_seconds_(sum|count)|e2e_request_latency_seconds_(sum|count))[{ ]/{
      if(!vv++){print "K vllm"}
      if(!m && match($0,/model_name="[^"]+"/)){print "N",substr($0,RSTART+12,RLENGTH-13);m=1}
      split($0,a,"{");split(a[1],b," ");k=substr(b[1],6)
      if(k=="num_requests_running")k="num_running_reqs"
      if(k=="num_requests_waiting")k="num_queue_reqs"
      if(k=="kv_cache_usage_perc"||k=="gpu_cache_usage_perc")k="token_usage"
      if(k=="request_success_total")k="num_requests_total"
      print "M",k,$NF
    }
    /^sglang:(gen_throughput|num_running_reqs|num_queue_reqs|cache_hit_rate|token_usage|prompt_tokens_total|generation_tokens_total|num_requests_total|time_to_first_token_seconds_(sum|count)|e2e_request_latency_seconds_(sum|count))[{ ]/{
      if(!m && match($0,/model_name="[^"]+"/)){print "N",substr($0,RSTART+12,RLENGTH-13);m=1}
      split($0,a,"{");split(a[1],b," ");print "M",substr(b[1],8),$NF
    }')
    read -r stamp rest < /proc/uptime
    printf '%s\nT %s\n' "$summary" "$stamp"
    if [[ -z $3 ]]; then
      models=$(probe "$port" v1/models | awk 'NR==1{print "V",$2} /"owned_by" *: *"sglang"/{sg=1} !m && /"data" *: *\[/ && match($0,/"id" *: *"[^"]+"/){s=substr($0,RSTART,RLENGTH);sub(/^"id" *: *"/,"",s);print "I",substr(s,1,length(s)-1);m=1} END{if(m&&sg)print "K sglang"}')
    fi
    printf '%s\n' "$models"
    if [[ $models == 'V 200'* && $models == *'K sglang'* &&
          ( $summary == 'H 404'* || ( $summary == 'H 200'* && $summary != *'M num_running_reqs '* ) ) ]]; then
      load_stats "$port"
    fi
    echo E
}
internal_stats(){
  # Share a short read-only sample between the two dashboards. No GPU queries.
  local now saved identity token="$2-$3-$4-$5" file="$cache/model-$1"
  flock -w 6 8 || return
  clock_now || return
  if [[ -f $file ]] && read -r saved identity < "$file" &&
      [[ $identity == "$token" && $saved =~ ^[0-9]+$ ]] && (( now>=saved && now-saved<4 )); then
    tail -n +2 "$file"
    return
  fi
  {
    echo "$now $token"
    inspect_model "$@"
  } > "$file.tmp" && mv -f -- "$file.tmp" "$file" && tail -n +2 "$file"
}
sample(){
  local table compute procinfo pid listener hex count conns uid inode src fd port model
  local -A sockets=() owners=() pipes=()
  local engine candidates="" allowed=" ALLOWED_HEX "
  local -A roots=() names=() engines=() users=()
  echo BEGIN
  compute=
  telemetry
  if [[ -n $compute ]]; then printf '%s\n' "$compute"; fi
  procinfo=$(ps -eo pid=,ppid=,uid=,user=,etime=,comm= | awk '$6~/^(sglang|pyexec|python|vllm|VLLM|uvicorn|gunicorn|ray::|pt_main)/{print "P",$1,$2,$3,$4,$5,$6}')
  printf '%s\n' "$procinfo"
  # No business ports configured: end after GPU and process telemetry.
  if [[ -z "ALLOWED_HEX" ]]; then
    echo END
    return
  fi
  table=$(awk -v allowed="ALLOWED_HEX" '
    BEGIN {n=split(allowed,a," "); for(i=1;i<=n;i++) keep[a[i]]=1}
    $4=="0A" || $4=="01" {
      split($2,z,":"); p=toupper(z[2])
      if (!(p in keep)) next
      if ($4=="0A"){l[p]++;u[p]=$8;ino[p]=$10}else c[p]++
    }
    END {for (p in l) print p,l[p],c[p]+0,u[p],ino[p]}
  ' /proc/net/tcp /proc/net/tcp6) || { echo PORT_ERROR; echo END; return; }
  echo PORTS
  while read -r hex count conns uid inode; do
    [[ -n $hex ]] || continue
    port=$((16#$hex))
    sockets[$inode]=$port
    owners[$port]=$uid
    echo L "$hex" "$count" "$conns"
    exec {fd}< <(inspect_model "$port" "$inode")
    pipes[$port]=$fd
  done <<< "$table"
  # Only inspect ancestors of current GPU workers, never enumerate arbitrary services.
  while read -r pid uid; do
    [[ -n $pid ]] || continue
    read -r listener engine model < <(awk 'BEGIN{RS="\0"; port="-"; engine="-"}
      /(^|\/)(vllm|vllm-omni)$/ || /^vllm(_omni)?\.entrypoints\.(openai\.api_server|cli\.main)$/ {engine="vllm"}
      /(^|\/)sglang$/ || /^sglang\.launch_server$/ || /(^|\/)launch_server\.py$/ ||
        /runpy\.run_module\(["\047]sglang\.launch_server["\047]/ {engine="sglang"}
      prev=="--host" {host=$0}
      /^--host=/ {host=substr($0,8)}
      prev=="--model" || prev=="--model-path" || prev=="serve" {path=$0}
      /^--model(-path)?=/ {path=substr($0,index($0,"=")+1)}
      prev=="--port" && /^[0-9]+$/ {port=$0}
      /^--port=[0-9]+$/ {port=substr($0,8)}
      prev=="--served-model-name" {name=$0}
      /^--served-model-name=/ {name=substr($0,index($0,"=")+1)}
      {prev=$0}
      END {
        if(host!="" && host!="127.0.0.1" && host!="localhost" && host!="0.0.0.0")engine="-"
        if(!name && engine!="-")name=path
        sub(/\/+$/,"",name)
        sub(/^.*\//,"",name)
        if(length(name)>160 || name !~ /^[A-Za-z0-9][A-Za-z0-9_.:+-]*$/) name=""
        print port,engine,name
      }' "/proc/$pid/cmdline" 2>/dev/null)
    if [[ -n $model ]]; then echo D "$pid" "$model"; fi
    if [[ $listener =~ ^[0-9]+$ && ${owners[$listener]-} == "$uid" ]]; then
       echo B "$pid" "$listener" arg
    elif [[ $engine != - && -n $model && $listener =~ ^[1-9][0-9]{3,4}$ ]] &&
         (( listener>=1024 && listener<=65535 )); then
       printf -v hex '%04X' "$listener"
       if [[ $allowed != *" $hex "* ]]; then
         candidates+=" $hex"
         roots[$hex]=$pid names[$hex]=$model engines[$hex]=$engine users[$hex]=$uid
       fi
    fi
    if [[ -r /proc/$pid/fd ]]; then
      while read -r inode; do
        port=${sockets[$inode]-}
        if [[ -n $port ]]; then echo B "$pid" "$port" fd; fi
      done < <(ls -l "/proc/$pid/fd" 2>/dev/null | sed -n 's/.*socket:\[\([0-9]*\)\]/\1/p')
    fi
  done < <(printf '%s\n%s\n' "$procinfo" "$compute" | awk '
    $1=="P"{parent[$2]=$3;uid[$2]=$4;cmd[$2]=$7}
    $1=="A"{p=$2;for(d=0;d<8 && p in parent && !seen[p]++;d++){
        if(cmd[p] !~ /^(sglang::|VLLM::Worker)/)print p,uid[p]
        p=parent[p]
    }}')
  if [[ -n $candidates ]]; then
    # Only exact IPv4 loopback / wildcard listeners owned by the serving user.
    while read -r hex uid inode; do
      [[ -n $hex && $uid == "${users[$hex]}" && $inode =~ ^[1-9][0-9]*$ ]] || continue
      port=$((16#$hex))
      pid=${roots[$hex]}
      [[ -d /proc/$pid ]] || continue
      if [[ -r /proc/$pid/fd ]]; then
        ls -l "/proc/$pid/fd" 2>/dev/null | grep -Fq "socket:[$inode]" || continue
      fi
      exec {fd}< <(internal_stats "$port" "$inode" "$pid" "${names[$hex]}" "${engines[$hex]}" 8>"$cache/model-$port.lock")
      pipes[$port]=$fd
    done < <(awk -v list="$candidates" '
      BEGIN {n=split(list,a," ");for(i=1;i<=n;i++)keep[a[i]]=1}
      $4=="0A" {split($2,b,":");p=toupper(b[2])
        if(p in keep && b[1]~/^(0100007F|00000000)$/){count[p]++;uid[p]=$8;ino[p]=$10}}
      END {for(p in count)if(count[p]==1)print p,uid[p],ino[p]}
    ' /proc/net/tcp)
  fi
  for port in "${!pipes[@]}"; do
    fd=${pipes[$port]}
    cat <&"$fd"
    exec {fd}<&-
  done
  echo END
}
while true; do
  clock_now || exit 1
  tick=$now
  sample
  clock_now || exit 1
  delay=$((5-now+tick))
  sleep "$((delay>0?delay:1))"
done
