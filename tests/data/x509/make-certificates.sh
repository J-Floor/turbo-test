#!/usr/bin/env bash
# Writes certificates.json and its keys with openssl 3, into the current directory.
set -euo pipefail
work=$(mktemp -d); trap 'rm -r "$work"' EXIT; out=$PWD; cd "$work"
DAYS=36500; declare -a names=()
key() { openssl genpkey -out "$1.key" "${@:2}" 2>/dev/null; }
key rsa -algorithm RSA -pkeyopt rsa_keygen_bits:2048
key ec -algorithm EC -pkeyopt ec_paramgen_curve:P-256
key ec384 -algorithm EC -pkeyopt ec_paramgen_curve:P-384
key ec521 -algorithm EC -pkeyopt ec_paramgen_curve:P-521
key ed -algorithm ED25519
# cert <name> <key> <extensions> <openssl req arguments...>: self-signed
cert() {
  names+=("$1")
  printf '[req]\ndistinguished_name=dn\nprompt=no\nstring_mask=utf8only\n[dn]\n%s\n[ext]\n%s\n%s\n' "${DN:-CN=example.com}" "$3" "${SECTIONS:-}" > "$1.cnf"
  openssl req -x509 -new -utf8 -key "$2.key" -config "$1.cnf" -extensions ext -days $DAYS -out "$1.pem" "${@:4}"
}
# issued <name> <key> <extensions> <issuer> <issuer key> <openssl x509 arguments...>
issued() {
  names+=("$1")
  printf '[ext]\n%s\n' "$3" > "$1.cnf"
  openssl req -new -key "$2.key" -subj "${SUBJ:-/CN=www.example.com}" -out "$1.csr"
  openssl x509 -req -in "$1.csr" -CA "$4.pem" -CAkey "$5.key" -extfile "$1.cnf" -extensions ext -days $DAYS -out "$1.pem" "${@:6}" 2>/dev/null
}
CA=$'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash'
DN=$'C=GB\nST=Example County\nO=Example Org\nCN=Example Root' cert root rsa "$CA" -set_serial 1 -sha256
issued leaf ec $'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth,clientAuth,1.3.6.1.4.1.99999.1\nauthorityKeyIdentifier=keyid\nsubjectAltName=DNS:www.example.com,DNS:*.example.org,DNS:f*.example.net,DNS:xn--bcher-kva.example,email:ops@example.com,URI:urn:example:service,IP:192.0.2.1,IP:2001:db8::1,RID:1.2.3.4\nauthorityInfoAccess=OCSP;URI:http://ocsp.example.com/,caIssuers;URI:http://ca.example.com/ca.crt' root rsa -set_serial 0x0abcdef0123456789abcdef -sha384
# alternative names that Node quotes
SECTIONS=$'[san]\nDNS.1=plain.example.com\nDNS.2="a.example.com, DNS:b.example.com"\nURI.1=urn:example:it\'s\nURI.2="urn:example:q\\\\"uote"\nURI.3="urn:example:back\\\\\\\\slash"\nemail.1="a b@example.com"\ndirName.1=dir\notherName.1=1.3.6.1.4.1.311.20.2.3;UTF8:user@example.com\notherName.2=1.3.6.1.4.1.311.20.2.3;FORMAT:UTF8,UTF8:zo\u00eb@example.com\notherName.3=1.3.6.1.5.5.7.8.7;IA5STRING:_ldap.example.com\notherName.4=1.2.3.4;UTF8:other\notherName.5=1.3.6.1.5.5.7.8.9;FORMAT:UTF8,UTF8:"b\u00fccher, x@example.com"\notherName.6=1.3.6.1.5.5.7.8.5;UTF8:me@example.com\notherName.7=1.3.6.1.5.5.7.8.8;UTF8:example.com\n[dir]\nC=GB\nO="Example, Org"\nCN=Example Directory\n[aia]\ncaIssuers;URI.1="http://ca.example.com/a,b"\nOCSP;URI.2=http://ocsp.example.com/\n1.2.3.4;DNS.3=x.example.com\ncaIssuers;dirName.4=dir' \
  cert quoted ec $'subjectAltName=@san\nauthorityInfoAccess=@aia' -set_serial 0x80
DN=$'0.O=Example, "Org" + <x>; \\\\\\\\ y\n1.O=Second\nOU=\\#hash\nL=B\u00fccher\nstreet=1 Example St\nserialNumber=42\nemailAddress=root@example.com\nDC=example\nUID=u1\nGN=Ann\nSN=Lee\ntitle=Dr\nbusinessCategory=Private\njurisdictionC=GB\n1.2.3.4.5=custom\nCN=mail.example.com' cert names ec384 '' -set_serial 0 -sha512
DN=$'CN=example.com\n+OU=multi' cert multi ec521 $'basicConstraints=CA:FALSE\nsubjectAltName=email:Ops@Example.com' -set_serial 5 -sha256
cert ed ed 'subjectAltName=DNS:.example.com,DNS:*.co.example,DNS:*,DNS:a.*.example.com' -set_serial 7
cert pss rsa 'subjectAltName=IP:127.0.0.1' -set_serial 8 -sha256 -sigopt rsa_padding_mode:pss -sigopt rsa_pss_saltlen:32
cert sha1 rsa 'keyUsage=digitalSignature' -set_serial 9 -sha1
DN='CN=Example Root' issued nosign ec 'basicConstraints=CA:TRUE' root rsa -set_serial 10 -sha224
SUBJ=/ issued empty ec 'subjectAltName=critical,DNS:only.example.com' root rsa -set_serial 11 -sha512
# names that no openssl configuration writes: a NUL, bytes that are not ASCII, unsupported kinds
SUBJ=/CN=odd issued odd ec 'subjectAltName=DER:30:82:00:b5:82:0b:61:00:62:2e:65:78:61:6d:70:6c:65:82:0d:63:61:66:c3:a9:2e:65:78:61:6d:70:6c:65:81:10:78:01:7f:22:40:65:78:61:6d:70:6c:65:2e:63:6f:6d:87:03:01:02:03:a4:02:30:00:82:00:86:10:75:72:6e:3a:65:78:61:6d:70:6c:65:3a:69:74:27:73:a3:02:30:00:a5:05:a1:03:0c:01:61:a0:15:06:0a:2b:06:01:04:01:82:37:14:02:03:a0:07:0c:05:61:01:22:c3:a9:a0:12:06:0a:2b:06:01:04:01:82:37:14:02:03:a0:04:04:02:7a:7a:88:06:2a:86:48:86:f7:0d:87:10:00:01:02:03:04:05:06:07:08:09:0a:0b:0c:0d:0e:0f:86:18:75:72:6e:3a:65:78:61:6d:70:6c:65:3a:61:3b:62:3d:3c:63:3e:2b:64:23:65:7e' root rsa -set_serial 12
{
  echo '{'
  for name in "${names[@]}"; do printf '"%s": %s,\n' "$name" "$(node -p 'JSON.stringify(require("fs").readFileSync(0,"utf8"))' < "$name.pem")"; done
  for name in rsa ec ec384 ec521 ed; do printf '"%sKey": %s%s\n' "$name" "$(node -p 'JSON.stringify(require("fs").readFileSync(0,"utf8"))' < "$name.key")" "$([ $name = ed ] || echo ,)"; done
  echo '}'
} > "$out/certificates.json"
