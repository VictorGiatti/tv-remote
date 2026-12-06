# Controle da TV

Controle remoto web para TVs LG com webOS. A página roda no navegador do celular e fala direto com a TV pela rede local (API SSAP do webOS, porta 3001). Não há servidor: o IP da TV e a chave de pareamento ficam apenas no aparelho, no `localStorage`.

Tem setas e OK, touchpad com cursor, volume, canal, apps, teclado, entradas HDMI, saída de som e comandos de voz em português, usando o reconhecimento de voz do navegador.

## Primeiro uso

1. Celular e TV no mesmo Wi-Fi, com a TV ligada.
2. Abra `https://IP-DA-TV:3001` uma vez e aceite o aviso de certificado (é o certificado da própria TV).
3. Abra a página. Se ela pedir acesso à rede local, permita, e aceite o pedido de conexão que aparece na TV.

Para passar o IP junto no link, use o fragmento, que nunca vai para o servidor: `.../#ip=192.168.0.10`.
