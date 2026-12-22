#!/usr/bin/env bash
# Writes certificates.json with openssl 3, into the current directory. Every certificate but
# "expired" is valid for a hundred years.
set -euo pipefail
out=$PWD; work=$(mktemp -d); trap 'rm -r "$work"' EXIT; cd "$work"; names=()
CA='basicConstraints=critical,CA:TRUE'; HOST='subjectAltName=DNS:localhost,IP:127.0.0.1'
openssl ecparam -genkey -name prime256v1 -noout | openssl pkcs8 -topk8 -nocrypt -out server.key
openssl ecparam -genkey -name prime256v1 -noout | openssl pkcs8 -topk8 -nocrypt -out other.key
# self <name> <key> <extension>...
self() { names+=("$1"); local name=$1 key=$2; shift 2
  { printf '[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=Example Server\n[ext]\n'; printf '%s\n' "$@"; } > "$name.cnf"
  openssl req -x509 -new -key "$key.key" -config "$name.cnf" -extensions ext -set_serial "${SERIAL:-1}" ${DATES:--days 36500} -out "$name.pem"; }
self ca server "$CA" "$HOST"
self plain server 'basicConstraints=CA:FALSE' "$HOST"
self usable server "$CA" "$HOST" 'keyUsage=critical,digitalSignature,keyCertSign' 'extendedKeyUsage=serverAuth'
self signOnly server "$CA" "$HOST" 'keyUsage=critical,keyCertSign,cRLSign'
self clientOnly server "$CA" "$HOST" 'extendedKeyUsage=clientAuth'
self anyUse server "$CA" "$HOST" 'extendedKeyUsage=anyExtendedKeyUsage'
self netscapeServer server "$CA" "$HOST" 'nsCertType=server'
self netscapeClient server "$CA" "$HOST" 'nsCertType=client'
self netscapeCa server "$CA" "$HOST" 'nsCertType=sslCA'
self unreadable server "$CA" "$HOST" 'nsCertType=DER:0500'
self ownKeyId server "$CA" "$HOST" 'subjectKeyIdentifier=hash' 'authorityKeyIdentifier=keyid:always'
self otherHost server "$CA" 'subjectAltName=DNS:other.example.com'
self otherKey other "$CA" "$HOST"
SERIAL=2 self renewed server "$CA" "$HOST"
printf '[ext]\n%s\n%s\n' "$CA" "$HOST" > expired.cnf
names+=(expired); openssl req -new -key server.key -subj '/CN=Example Server' -out expired.csr
mkdir ca; : > ca/index.txt; echo 01 > ca/serial
printf '[ca]\ndefault_ca=c\n[c]\ndatabase=ca/index.txt\nserial=ca/serial\nnew_certs_dir=ca\ndefault_md=sha256\npolicy=p\n[p]\ncommonName=supplied\n' > ca.cnf
openssl ca -batch -selfsign -config ca.cnf -keyfile server.key -in expired.csr -extfile expired.cnf -extensions ext -startdate 20200101000000Z -enddate 20210101000000Z -notext -out expired.pem 2>/dev/null
names+=(future); : > ca/index.txt; openssl ca -batch -selfsign -config ca.cnf -keyfile server.key -in expired.csr -extfile expired.cnf -extensions ext -startdate 21000101000000Z -enddate 21010101000000Z -notext -out future.pem 2>/dev/null
# a CA certificate that the first one issued
names+=(issued); openssl req -new -key other.key -subj '/CN=Example Issued' -out issued.csr
openssl x509 -req -in issued.csr -CA ca.pem -CAkey server.key -extfile expired.cnf -extensions ext -set_serial 9 -days 36500 -out issued.pem 2>/dev/null
# a CA certificate that an authority with the same name but another key issued
self namesake other "$CA" 'subjectKeyIdentifier=hash'
printf '[ext]\n%s\n%s\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always\n' "$CA" "$HOST" > same.cnf
names+=(sameName); openssl x509 -req -in expired.csr -CA namesake.pem -CAkey other.key -extfile same.cnf -extensions ext -set_serial 10 -days 36500 -out sameName.pem 2>/dev/null
json() { node -p 'JSON.stringify(require("fs").readFileSync(0,"utf8"))' < "$1"; }
{ echo '{'; for name in "${names[@]}"; do echo "\"$name\": $(json "$name.pem"),"; done; echo "\"serverKey\": $(json server.key),"; echo "\"otherKey_\": $(json other.key)"; echo '}'; } | sed 's/"otherKey_"/"secondKey"/' > "$out/certificates.json"
