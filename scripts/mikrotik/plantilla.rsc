# BPGO - control de servicio, nodo __NODO__
# Se importa UNA vez en este router:  /import file-name=bpgo-__NODO__.rsc
# Hace dos cosas, ambas solo hacia operaciones.bpgo.cl (el router llama; nadie entra al router):
#   bpgo-usuarios (cada 10 min): envía la lista "usuario;perfil" de los PPPoE para cruzarla con la planilla.
#   bpgo-cola (cada 1 min): pide las ordenes pendientes, cambia el perfil del PPPoE, cierra su sesion y confirma.
# Mientras el control este apagado en el servidor, bpgo-cola no recibe ordenes y no cambia nada.

/system script remove [find name="bpgo-usuarios"]
/system script remove [find name="bpgo-cola"]

/system script add name=bpgo-usuarios policy=ftp,read,write,policy,test source={
:local nodo "__NODO__"
:local token "__TOKEN__"
:local out ""
:foreach s in=[/ppp secret find] do={
  :local n [/ppp secret get $s name]
  :local p [/ppp secret get $s profile]
  :if ([:len $out] > 0) do={ :set out ($out . ",") }
  :set out ($out . $n . ";" . $p)
}
:if ([:len $out] > 0) do={
  :do {
    /tool fetch url=("https://operaciones.bpgo.cl/api/mikrotik/usuarios?nodo=" . $nodo) http-method=post http-data=$out http-header-field=("x-token: " . $token . ",content-type: text/plain") check-certificate=yes output=none
  } on-error={ :log warning "bpgo: no se pudo enviar la lista de usuarios" }
}
}

/system script add name=bpgo-cola policy=ftp,read,write,policy,test source={
:local nodo "__NODO__"
:local token "__TOKEN__"
:local base "https://operaciones.bpgo.cl/api/mikrotik"
:local hdr ("x-token: " . $token)
:local res ""
:do {
  :set res [/tool fetch url=($base . "/cola?nodo=" . $nodo) http-header-field=$hdr check-certificate=yes output=user as-value]
} on-error={
  :log warning "bpgo: no se pudo consultar la cola"
  :return false
}
:local data ($res->"data")
:while ([:len $data] > 0) do={
  :local item $data
  :local pos [:find $data ","]
  :if ([:typeof $pos] = "num") do={
    :set item [:pick $data 0 $pos]
    :set data [:pick $data ($pos + 1) [:len $data]]
  } else={
    :set data ""
  }
  :local p1 [:find $item ";"]
  :local id [:pick $item 0 $p1]
  :local rest [:pick $item ($p1 + 1) [:len $item]]
  :local p2 [:find $rest ";"]
  :local action [:pick $rest 0 $p2]
  :set rest [:pick $rest ($p2 + 1) [:len $rest]]
  :local p3 [:find $rest ";"]
  :local user [:pick $rest 0 $p3]
  :local prof [:pick $rest ($p3 + 1) [:len $rest]]
  :local ok 0
  :local detalle "accion_desconocida"
  :if ($action = "reconnect") do={
    :if ([:len [/ppp profile find name=$prof]] = 0) do={
      :set detalle "perfil_no_existe"
    } else={
      :local sec [/ppp secret find name=$user]
      :if ([:len $sec] = 0) do={
        :set detalle "usuario_no_existe"
      } else={
        /ppp secret set $sec profile=$prof
        :foreach a in=[/ppp active find name=$user] do={ /ppp active remove $a }
        :set ok 1
        :set detalle "ok"
        :log info ("bpgo: reconectado " . $user . " perfil " . $prof)
      }
    }
  }
  :do {
    /tool fetch url=($base . "/confirmar?nodo=" . $nodo . "&id=" . $id . "&ok=" . $ok . "&detalle=" . $detalle) http-method=post http-data="ok" http-header-field=$hdr check-certificate=yes output=none
  } on-error={ :log warning "bpgo: no se pudo confirmar la orden" }
}
}

/system scheduler remove [find name="bpgo-usuarios"]
/system scheduler remove [find name="bpgo-cola"]
/system scheduler add name=bpgo-usuarios interval=10m start-time=startup policy=ftp,read,write,policy,test on-event="/system script run bpgo-usuarios"
/system scheduler add name=bpgo-cola interval=1m start-time=startup policy=ftp,read,write,policy,test on-event="/system script run bpgo-cola"
