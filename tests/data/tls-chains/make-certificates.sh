#!/usr/bin/env bash
# Writes certificates.json and cases.json with openssl 3 and Node 24, next to this script: the
# certificates of many chains, and Node's verdict on each for a server and for a client.
# Every certificate that is not about dates is valid for a hundred years.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); work=$(mktemp -d); trap 'rm -r "$work"' EXIT; cd "$work"
CA='basicConstraints=critical,CA:TRUE'; NC='basicConstraints=CA:FALSE'; L='subjectAltName=DNS:localhost,IP:127.0.0.1'
KS='keyUsage=critical,keyCertSign,cRLSign'; SK='subjectKeyIdentifier=hash'; AK='authorityKeyIdentifier=keyid:always'
ec() { openssl ecparam -genkey -name "${1:-prime256v1}" -noout | openssl pkcs8 -topk8 -nocrypt; }
rsa() { openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:"$1" 2>/dev/null; }
# three keys serve all: one for the authorities, one for a stranger and one for the peers
ec > authority.key; ec > stranger.key; ec > peer.key; rsa 2048 > rsa2048.key; rsa 1024 > rsa1024.key; ec secp521r1 > p521.key
serial=100
# certificate <name> <subject> <issuer or self> <extension>...; KEY and HASH, FROM and TO change it
certificate() {
  local name=$1 subject=$2 issuer=$3; shift 3; serial=$((serial + 1))
  cp "${KEY:-peer}.key" "$name.key"
  printf '%s\n' '[ca]' 'default_ca=d' '[d]' 'database=index' 'serial=serial' 'new_certs_dir=.' "default_md=${HASH:-sha256}" 'policy=p' 'x509_extensions=v' 'unique_subject=no' '[p]' 'CN=optional' 'O=optional' '[v]' "$@" > ca.cnf
  : > index; printf '%06d\n' "${SERIAL:-$serial}" > serial
  openssl req -new -key "$name.key" -subj "$subject" -multivalue-rdn -out request
  local by=(-cert "$issuer.pem" -keyfile "$issuer.key"); [ "$issuer" = self ] && by=(-selfsign -keyfile "$name.key")
  openssl ca -batch -notext -preserveDN -config ca.cnf "${by[@]}" -in request -out "$name.pem" -startdate "${FROM:-20240101000000Z}" -enddate "${TO:-21240101000000Z}" 2>/dev/null || { echo "$name failed" >&2; exit 1; }
}
root() { local name=$1 subject=$2; shift 2; KEY=${KEY:-authority} certificate "$name" "$subject" self "$@"; }
above() { local name=$1 subject=$2 issuer=$3; shift 3; KEY=${KEY:-authority} certificate "$name" "$subject" "$issuer" "$@"; }
peer() { local name=$1 issuer=$2; shift 2; certificate "$name" "${SUBJECT:-/CN=localhost}" "$issuer" "$@"; }
# row <name> <certificates that the peer sends> <ca> [crl] [partial]
row() { echo "$1|$2|$3|${4:-}|${5:-}" >> rows; }

root r /CN=Root "$CA" "$KS" "$SK"; peer ok r $NC $L $SK $AK
row ok ok r; row unknown ok other; row rootSent 'ok r' r; row partial ok ok '' yes
KEY=stranger root other /CN=Root "$CA" "$KS" "$SK"; row bothSameName ok 'other r'
KEY=stranger root namesake /CN=Root "$CA" "$KS"; row sameNameOtherKey ok namesake
root again /CN=Root "$CA" "$KS" "$SK"; row reissuedRoot ok again
peer bySerial r $NC $L 'authorityKeyIdentifier=keyid:always,issuer:always'; row akiSerial bySerial r; row akiSerialReissued bySerial again
root otherId /CN=Root "$CA" "$KS" subjectKeyIdentifier=01020304; row akiKeyidOther ok otherId
root spaced '/CN=ROOT ' "$CA" "$KS" "$SK"; row nameInCapitals ok spaced
openssl x509 -in ok.pem -outform der > der; node -e 'const fs=require("fs");const b=fs.readFileSync("der");b[b.length-1]^=1;fs.writeFileSync("der",b)'
openssl x509 -in der -inform der -out badSignature.pem; row badSignature badSignature r

# what a root and an authority in between may do
root rnoku '/CN=R noku' "$CA" "$SK"; peer l1 rnoku $NC $L; row rootNoKeyUsage l1 rnoku
root rds '/CN=R ds' "$CA" keyUsage=digitalSignature "$SK"; peer l2 rds $NC $L; row rootNoCertSign l2 rds; row rootNoCertSignPartial l2 rds '' yes
root rnc '/CN=R notca' $NC "$SK"; peer l3 rnc $NC $L; row rootNotCa l3 rnc; row rootNotCaPartial l3 rnc '' yes
root rnb '/CN=R nobc' "$SK"; peer l4 rnb $NC $L; row rootNoConstraints l4 rnb
root rku '/CN=R kuonly' "$KS"; peer l5 rku $NC $L; row rootKeyUsageOnly l5 rku
root rp0 '/CN=R path0' 'basicConstraints=critical,CA:TRUE,pathlen:0' "$KS" "$SK"; above ip0 '/CN=I p0' rp0 "$CA" "$KS" $SK $AK; peer l6 ip0 $NC $L; row rootPath0 'l6 ip0' rp0
peer l7 rp0 $NC $L; row rootPath0Direct l7 rp0
above i /CN=Inter r "$CA" "$KS" $SK $AK; peer l8 i $NC $L $SK $AK
row between 'l8 i' r; row betweenMissing l8 r; row betweenInCa l8 'r i'; row betweenOnly l8 i; row betweenOnlySent 'l8 i' i; row betweenPartial l8 i '' yes
row chainSent 'l8 i r' r; row chainSentUntrusted 'l8 i r' other; row unordered 'l8 r ok i' r
above ids '/CN=I ds' r "$CA" keyUsage=digitalSignature $SK $AK; peer l9 ids $NC $L; row betweenNoCertSign 'l9 ids' r
above inc '/CN=I notca' r $NC $SK $AK; peer l10 inc $NC $L; row betweenNotCa 'l10 inc' r
above iku '/CN=I kuonly' r "$KS" $SK $AK; peer l11 iku $NC $L; row betweenKeyUsageOnly 'l11 iku' r
above ip '/CN=I path' r 'basicConstraints=critical,CA:TRUE,pathlen:0' "$KS" $SK $AK; above i2 '/CN=I2' ip "$CA" "$KS" $SK $AK; peer l12 i2 $NC $L; row betweenPath0 'l12 i2 ip' r
above ipr '/CN=I path' ip "$CA" "$KS" $SK $AK; peer l13 ipr $NC $L; row betweenPath0Renewed 'l13 ipr ip' r
for use in clientAuth serverAuth anyExtendedKeyUsage; do
  root "r$use" "/CN=R $use" "$CA" "$KS" extendedKeyUsage=$use "$SK"; peer "lr$use" "r$use" $NC $L; row "root[$use]" "lr$use" "r$use"
  above "i$use" "/CN=I $use" r "$CA" "$KS" extendedKeyUsage=$use $SK $AK; peer "li$use" "i$use" $NC $L; row "between[$use]" "li$use i$use" r
done
root rns '/CN=R ns' "$CA" "$KS" nsCertType=server "$SK"; peer l14 rns $NC $L; row rootNetscapeServer l14 rns
root rnsca '/CN=R nsca' nsCertType=sslCA "$SK"; peer l15 rnsca $NC $L; row rootNetscapeCa l15 rnsca

# dates
FROM=20200101000000Z TO=20210101000000Z root rexp '/CN=R exp' "$CA" "$KS" "$SK"; peer l16 rexp $NC $L; row rootExpired l16 rexp; row rootExpiredPartial l16 rexp '' yes
root rrenewed '/CN=R exp' "$CA" "$KS" "$SK"; row rootExpiredAndRenewed l16 'rexp rrenewed'
FROM=21000101000000Z root rfut '/CN=R fut' "$CA" "$KS" "$SK"; peer l17 rfut $NC $L; row rootFuture l17 rfut
FROM=20200101000000Z TO=20210101000000Z above iexp '/CN=I exp' r "$CA" "$KS" $SK $AK; peer l18 iexp $NC $L; row betweenExpired 'l18 iexp' r
FROM=20200101000000Z TO=20210101000000Z peer l19 r $NC $L; row expired l19 r; row expiredUnknown l19 other
FROM=21000101000000Z peer l20 r $NC $L; row future l20 r

# one extension at a time, on a plain certificate and on a CA's
n=0
for extension in extendedKeyUsage={clientAuth,serverAuth,anyExtendedKeyUsage,msSGC,nsSGC,emailProtection} keyUsage={keyCertSign,keyEncipherment,keyAgreement,digitalSignature} nsCertType={client,server,email} \
  '2.16.840.1.113730.1.1=DER:0500' '2.5.29.15=DER:0500' '2.5.29.37=DER:0500' '2.5.29.31=DER:0500' '1.3.6.1.5.5.7.1.1=DER:0500' '2.5.29.32=DER:0500' '1.2.3.4=DER:0500' '1.2.3.4=critical,DER:0500' \
  policyConstraints=critical,requireExplicitPolicy:0 certificatePolicies=critical,1.2.3 'crlDistributionPoints=URI:http://example.com/list'; do
  n=$((n + 1)); peer "x$n" r $NC $L "$extension"; row "peer[$extension]" "x$n" r; peer "y$n" r $CA $L "$extension"; row "authority[$extension]" "y$n" r
done
peer ca r "$CA" $L; row authority ca r; peer cai i "$CA" $L; row authorityBetween 'cai i' r; peer cads rds "$CA" $L; row authorityRootNoCertSign cads rds
root rbad '/CN=R bad' "$CA" "$KS" 2.5.29.31=DER:0500 "$SK"; peer l21 rbad $NC $L; row rootUnreadable l21 rbad
above ibad '/CN=I bad' r "$CA" "$KS" 2.16.840.1.113730.1.1=DER:0500 $SK $AK; peer l22 ibad $NC $L; row betweenUnreadable 'l22 ibad' r

# self-signed
certificate self /CN=localhost self $NC $L; row self self self; row selfUnknown self r; row selfPartial self self '' yes
SERIAL=999 certificate selfAgain /CN=localhost self $NC $L; row selfReissued selfAgain self
certificate selfCa /CN=localhost self "$CA" $L; row selfCa selfCa selfCa; row selfCaUnknown selfCa r
peer l23 self $NC $L; row signedByPeer l23 self

# name constraints
constrained() { root "$1" "/CN=R $1" "$CA" "$KS" "$SK" "$2" "${@:4}"; peer "l$1" "$1" $NC $3; row "$1" "l$1" "$1"; }
constrained namesIn 'nameConstraints=critical,permitted;DNS:localhost,permitted;IP:127.0.0.0/255.0.0.0' $L
constrained namesOut 'nameConstraints=critical,permitted;DNS:other.test' $L
constrained namesAddress 'nameConstraints=critical,permitted;IP:10.0.0.0/255.0.0.0' $L
constrained namesUnder 'nameConstraints=critical,permitted;DNS:b.test' subjectAltName=DNS:a.b.test
constrained namesBeside 'nameConstraints=critical,permitted;DNS:b.test' subjectAltName=DNS:ab.test
constrained namesExcluded 'nameConstraints=critical,excluded;DNS:localhost' $L
constrained namesMail 'nameConstraints=critical,excluded;email:b.test' subjectAltName=email:a@b.test
constrained namesUri 'nameConstraints=critical,excluded;URI:b.test' subjectAltName=URI:https://a.test/
constrained namesDirectory 'nameConstraints=critical,permitted;dirName:dd' $L '[dd]' 'O=Only'
constrained namesCommon 'nameConstraints=critical,permitted;DNS:other.test' $SK
SUBJECT=/CN=host.test peer lcommon namesCommon $NC; row namesCommonHost lcommon namesCommon
above iname '/CN=I name' r "$CA" "$KS" $SK $AK 'nameConstraints=critical,permitted;DNS:other.test'; peer l24 iname $NC $L; row namesBetween 'l24 iname' r

# strength and kinds of key
KEY=rsa2048 root rrsa '/CN=R rsa' "$CA" "$KS" "$SK"; peer l25 rrsa $NC $L; row rsa l25 rrsa
HASH=sha512 peer l26 rrsa $NC $L; row rsaSha512 l26 rrsa
HASH=sha1 peer l27 rrsa $NC $L; row sha1 l27 rrsa
HASH=sha1 KEY=rsa2048 root rsha1 '/CN=R sha1' "$CA" "$KS" "$SK"; peer l28 rsha1 $NC $L; row rootSha1 l28 rsha1
HASH=sha1 above isha1 '/CN=I sha1' rrsa "$CA" "$KS" $SK $AK; peer l29 isha1 $NC $L; row betweenSha1 'l29 isha1' rrsa
KEY=rsa1024 root r1024 '/CN=R 1024' "$CA" "$KS" "$SK"; peer l30 r1024 $NC $L; row root1024 l30 r1024
KEY=rsa1024 peer l31 r $NC $L; row rsa1024 l31 r
KEY=p521 root r521 '/CN=R 521' "$CA" "$KS" "$SK"; HASH=sha512 peer l32 r521 $NC $L; row rootP521 l32 r521

# revocation lists: list <name> <issuer> <last update> <next update> <revoked certificate>...
list() {
  local name=$1 issuer=$2 from=$3 to=$4; shift 4; : > index
  for one in "$@"; do printf 'R\t21240101000000Z\t250101000000Z\t%s\tunknown\t/CN=x\n' "$(openssl x509 -in "$one.pem" -noout -serial | cut -d= -f2)" >> index; done
  echo 01 > number; printf '%s\n' '[ca]' 'default_ca=c' '[c]' 'database=index' ${V1:-crlnumber=number crl_extensions=e} 'default_md=sha256' '[e]' "$AK" ${SCOPE:-} '[scope]' ${ONLY:-} > crl.cnf
  openssl ca -gencrl -config crl.cnf -keyfile "$issuer.key" -cert "$issuer.pem" -crl_lastupdate "$from" -crl_nextupdate "$to" -out "$name.crl" 2>/dev/null
}
Y24=20240601000000Z Y25=20250601000000Z LATE=21230101000000Z
list clean r $Y24 $LATE; list revokes r $Y25 $LATE ok; list revokesBetween r $Y25 $LATE i; list expired r $Y24 $Y25; list future r 21000101000000Z $LATE; list between i $Y24 $LATE; list stranger other $Y24 $LATE
V1=unused=1 list version1 r $Y25 $LATE ok
SCOPE=issuingDistributionPoint=critical,@scope ONLY=onlyCA=TRUE list onlyCa r $Y25 $LATE ok
SCOPE=issuingDistributionPoint=critical,@scope ONLY=onlyuser=TRUE list onlyPeers r $Y25 $LATE ok
SCOPE=issuingDistributionPoint=critical,@scope ONLY=fullname=URI:http://example.com/list list placed r $Y25 $LATE ok x24
SCOPE=1.2.3.4=critical,DER:0500 list demanding r $Y25 $LATE
SCOPE=2.5.29.27=critical,DER:020101 list delta r $Y25 $LATE ok
root rks '/CN=R ks' "$CA" keyUsage=critical,keyCertSign "$SK"; peer l33 rks $NC $L $AK; list noCrlSign rks $Y24 $LATE
for lists in clean revokes 'clean revokes' 'revokes clean' expired 'expired clean' 'clean expired' 'expired revokes' future 'future clean' stranger 'stranger revokes' between version1 onlyCa 'onlyCa clean' onlyPeers placed demanding 'demanding clean' delta 'delta clean'; do row "crl[$lists]" ok r "$lists"; done
row 'crlPlaced' x24 r 'placed'; row 'crlPlacedAndClean' x24 r 'placed clean'
for lists in clean 'clean between' 'revokesBetween between' between; do row "crlBetween[$lists]" 'l8 i' r "$lists"; done
row crlAuthority ca r clean; row crlSelfCa selfCa selfCa clean; row crlNoCrlSign l33 rks noCrlSign; row crlUnknown ok other clean
node "$here/make-odd.cjs"
node "$here/make-cases.cjs" "$here"
