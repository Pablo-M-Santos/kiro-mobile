# Kiro Mobile Bridge

Acompanhe e controle sessões do agente do **Kiro IDE** pelo celular — de casa, pela rede local, ou de qualquer lugar, via Tailscale.

A ponte (bridge) roda no seu computador, conversa com o Kiro pelo **Chrome DevTools Protocol (CDP)** e entrega uma interface mobile com o chat, os arquivos/código e as tasks da sessão, atualizada em tempo real por WebSocket.

<img width="1829" height="1065" alt="Interface mobile do Kiro Mobile Bridge" src="https://github.com/user-attachments/assets/d548c43b-4501-4d66-aed7-ad021a44f9cb" />

> **Origem do projeto:** este repositório é um fork/evolução do [kiro-mobile-bridge](https://github.com/4regab/kiro-mobile-bridge), criado por **James Gabriele ([@4regab](https://github.com/4regab))** e publicado sob licença MIT. A base é dele; as melhorias listadas mais abaixo foram desenvolvidas por **Pablo Moreira Santos ([@Pablo-M-Santos](https://github.com/Pablo-M-Santos))**. Este fork não é o projeto original nem o pacote oficial do npm — `npx kiro-mobile-bridge` instala a versão original, sem as melhorias daqui. Para usar esta versão, clone este repositório.

## Quem fez o quê

### Base original — James Gabriele (@4regab)

- Servidor Node.js que descobre instâncias do Kiro nas portas de depuração (9000–9003, 9222 e 9229) e se conecta via CDP.
- Interface mobile com navegação por abas: **Chat** (ver e enviar mensagens ao agente), **Código** (explorador de arquivos e editor com destaque de sintaxe) e **Tasks** (arquivos de spec do Kiro).
- Captura de snapshots da interface do Kiro (chat, editor e tasks) com polling adaptativo e sincronização por hash — só envia atualização quando algo muda.
- Atualizações em tempo real por WebSocket e injeção de mensagens/cliques na interface do Kiro via CDP.
- Autenticação por código de acesso (OTP) de 6 dígitos gerado na inicialização, com limite de tentativas e bloqueio temporário, e sessão em cookie `HttpOnly`.
- Acesso pela rede local (LAN), publicação no npm e a estrutura modular do código descrita abaixo.

### Melhorias deste fork — Pablo Moreira Santos (@Pablo-M-Santos)

- **Acesso de fora de casa com Tailscale (`--tailscale`)**: o servidor escuta só em `127.0.0.1` e é publicado com `tailscale serve` em HTTPS (`https://<máquina>.<tailnet>.ts.net:8443`), acessível de qualquer rede onde o celular tenha Tailscale. O cookie de sessão ganha a flag `Secure`.
- **QR code no terminal**: a URL com o código de acesso é impressa como QR code para entrar sem digitar (`--no-qr` desativa).
- **App instalável (PWA)**: manifest, service worker e ícones — dá para adicionar à tela inicial do celular e abrir como app.
- **Notificações push**: toque no sino na barra superior para ser avisado quando o agente termina uma tarefa, mesmo com o app fechado e o celular bloqueado. A detecção usa dois sinais da interface do Kiro (barra "Working" e botão de interromper) com confirmação de ociosidade.
- **Dispositivos pareados**: no modo Tailscale, digitar o código uma vez pareia o aparelho, que continua logado entre reinicializações da ponte e do Kiro. Dá para listar e revogar dispositivos pela linha de comando.
- **Configuração persistente** em `~/.config/kiro-mobile-bridge/` (arquivos com permissão `600`): chaves VAPID/assinaturas push e tokens de dispositivos — estes guardados apenas como hash SHA-256.
- **Inicialização automática no Linux**: scripts que fazem o Kiro sempre abrir com a porta de depuração e sobem a ponte junto com o projeto, incluindo a correção do processo órfão `dconf watch` que segurava a porta 9000 e travava a ponte em "Waiting for Kiro...".
- **Ajustes de desempenho e sessão**: compressão HTTP, polling de snapshot ocioso mais rápido (800 ms → 400 ms) e cookie `SameSite=Lax` para abrir o app a partir de uma notificação ou do ícone sem perder o login.

## Como funciona

```
┌─────────────────┐     CDP      ┌─────────────────┐
│   Kiro IDE      │◄────────────►│  Bridge Server  │
│ (portas 9000-   │              │   (porta 3000)  │
│  9003, 9222...) │              └────────┬────────┘
└─────────────────┘                       │
                                     HTTP + WebSocket
                                          │
                                 ┌────────▼────────┐
                                 │  Cliente mobile │
                                 │   (navegador)   │
                                 └─────────────────┘
```

1. **Descoberta**: o servidor procura instâncias do Kiro nas portas 9000–9003, 9222 e 9229 (intervalo adaptativo: 10 s → 30 s quando estável).
2. **Conexão**: conecta ao Kiro via WebSocket do CDP.
3. **Snapshots**: captura chat, editor e tasks com polling adaptativo (200 ms ativo → 400 ms ocioso).
4. **Mensagens e cliques**: injeta texto e cliques na interface do Kiro via CDP.
5. **Notificações** (fork): observa o estado do agente e dispara push quando ele fica ocioso após trabalhar.

## Padrão do código

O projeto segue o padrão estabelecido na base original, mantido nas melhorias:

- **Node.js 18+ com ES modules** (`import`/`export`), **sem etapa de build** — é clonar, `npm install` e rodar.
- **Backend**: Express (HTTP) + `ws` (WebSocket). **Frontend**: HTML/CSS/JS puro (vanilla), otimizado para celular, em um único arquivo autocontido (`src/public/index.html`), sem framework nem bundler.
- **Arquitetura modular com separação de responsabilidades**: cada serviço cuida de um domínio, rotas ficam separadas da lógica e utilitários são compartilhados.
- **Convenções**: arquivos em minúsculas com hífen e nome descritivo do domínio (`snapshot.js`, `config-dir.js`); `async/await`; comentários JSDoc nas APIs públicas; constantes de configuração centralizadas em `src/utils/constants.js`.
- **Scripts de automação em Bash** (`scripts/`), voltados ao Linux, sem tocar em nada fora do diretório do usuário.
- As decisões de arquitetura e as specs do projeto ficam registradas em `.kiro/` (steering, specs, prompts e hooks do próprio Kiro).

```
kiro-mobile-bridge/
├── src/
│   ├── server.js            # Orquestração: Express + WebSocket + descoberta do Kiro
│   ├── routes/
│   │   └── api.js           # Endpoints REST da interface mobile
│   ├── middleware/
│   │   └── auth.js          # Código de acesso (OTP), sessão e pareamento
│   ├── services/
│   │   ├── cdp.js           # Conexão via Chrome DevTools Protocol
│   │   ├── snapshot.js      # Captura de chat/editor/tasks e estado do agente
│   │   ├── click.js         # Cliques em elementos da interface do Kiro
│   │   ├── message.js       # Injeção de mensagens no chat
│   │   ├── devices.js       # Dispositivos pareados (fork)
│   │   ├── push.js          # Notificações Web Push / VAPID (fork)
│   │   └── notifier.js      # Aviso quando o agente termina (fork)
│   ├── utils/
│   │   ├── constants.js     # Portas, intervalos e limites
│   │   ├── config-dir.js    # Diretório de configuração persistente (fork)
│   │   ├── tailscale.js     # Publicação HTTPS via Tailscale Serve (fork)
│   │   ├── hash.js          # Hash para detecção de mudanças
│   │   ├── network.js       # Detecção do IP local
│   │   └── security.js      # Validação de entrada, path traversal e XSS
│   └── public/              # Interface mobile (HTML/CSS/JS) + PWA (fork)
├── scripts/                 # Automação Linux: launcher, task e subida da ponte (fork)
├── .kiro/                   # Steering, specs e prompts do projeto
├── package.json
└── LICENSE                  # MIT (copyright do autor original)
```

## Requisitos

- **Node.js 18+**
- **Kiro IDE**
- Para acesso de fora de casa e notificações: **Tailscale** instalado no computador e no celular

## Instalação e uso

### 1. Abra o projeto no Kiro e feche o Kiro

A ponte precisa de uma sessão de workspace para detectar e se conectar.

### 2. Inicie o Kiro com a porta de depuração

```bash
kiro --remote-debugging-port=9000
```

### 3. Clone este fork e suba a ponte

```bash
git clone https://github.com/Pablo-M-Santos/kiro-mobile.git
cd kiro-mobile
npm install
npm start
```

Você verá algo como:

```
Kiro Mobile Bridge
─────────────────────
Local:   http://localhost:3000
Network: http://192.168.16.106:3000

🔑 Access Code: 847291

Enter this code on your device to connect.
```

Junto aparece um QR code com a URL e o código — é só apontar a câmera do celular.

### 4. Abra no celular

1. No modo rede local, o celular precisa estar no **mesmo Wi-Fi** do computador.
2. Escaneie o QR code do terminal ou abra a URL **Network** no navegador do celular.
3. Se pedir, digite o **código de 6 dígitos** exibido no terminal.
4. Use as abas para navegar entre Chat, Código e Tasks.

> No modo rede local (HTTP), o login vale até o servidor reiniciar e nada é gravado em disco. Para manter o aparelho logado entre reinicializações, use o modo Tailscale abaixo.

## Acesso de fora de casa (Tailscale)

```bash
node src/server.js --tailscale
```

- O servidor escuta apenas em `127.0.0.1` e é publicado com `tailscale serve` como `https://<máquina>.<tailnet>.ts.net:8443`, alcançável de qualquer rede onde o celular rode Tailscale. A configuração do Serve existe só enquanto a ponte roda.
- Configuração única: habilite HTTPS/Serve na sua tailnet (a ponte imprime o link se faltar) e instale o Tailscale no celular.
- A porta HTTPS pode ser trocada com `TAILSCALE_HTTPS_PORT` (443, 8443 ou 10000).
- Não pode ser combinado com `--no-auth`.

## App instalável e notificações push

Com a URL HTTPS do Tailscale aberta no celular, adicione o app à tela inicial para usá-lo como aplicativo. Depois, toque no **sino** na barra superior para receber uma notificação quando o agente do Kiro terminar uma tarefa. A notificação não é enviada enquanto o app está aberto na tela e funciona com o app fechado e o celular bloqueado.

- Requer HTTPS (use `--tailscale`) e internet no computador: as notificações passam pelo serviço de push do navegador (FCM, Apple ou Mozilla), com o texto curto criptografado.
- **Android (Chrome)**: abra a URL do Tailscale, toque no sino e permita.
- **iPhone (iOS 16.4+)**: push só funciona no app instalado, que tem cookies próprios. Abra a URL no Safari **sem** o QR code, toque em Compartilhar > Adicionar à Tela de Início, abra o app pelo ícone, digite o código de acesso e toque no sino.
- Chaves VAPID e assinaturas ficam em `~/.config/kiro-mobile-bridge/push.json` (permissão `600`; outro diretório com `KMB_CONFIG_DIR`). As assinaturas sobrevivem a reinicializações e o servidor só envia para serviços de push conhecidos.
- `--no-push` desativa as notificações. `KMB_IDLE_CONFIRM_MS` muda o tempo de confirmação de ociosidade (padrão: 3 s).

## Dispositivos pareados

No modo `--tailscale`, digitar o código de acesso uma vez **pareia** o aparelho: ele continua logado entre reinicializações da ponte e do Kiro, e o app instalado abre direto. O código exibido na inicialização só é necessário para parear um aparelho novo (um por inicialização do servidor).

```bash
node src/server.js --devices          # lista: id, nome, pareado em, último uso
node src/server.js --revoke <id>      # remove um aparelho (vale em até 1 s com a ponte rodando)
node src/server.js --revoke-all       # remove todos
```

- Guardados em `~/.config/kiro-mobile-bridge/devices.json` (permissão `600`), apenas com o hash SHA-256 de cada token.
- Sem expiração: o cookie (`HttpOnly`, `Secure`, `SameSite=Lax`) é renovado com o uso. Limite de 10 aparelhos; parear o 11º remove o menos usado recentemente.
- Revogar um aparelho não remove a assinatura push dele; se precisar, desative as notificações no celular (ícone do sino).

## Inicialização automática no Linux

Duas peças opcionais, ambas no diretório do usuário (nada em `/usr` é alterado):

1. **Launcher** (`scripts/install-launcher.sh`): sobrescreve a entrada de menu do Kiro para o seu usuário, de modo que o Kiro sempre abra com `--remote-debugging-port=9000`. Se o Kiro já estiver aberto sem a porta, uma notificação da área de trabalho pede para fechar e reabrir. Desfaça com `scripts/uninstall-launcher.sh` e reinstale se mover o projeto de lugar.
2. **Task por projeto** (`scripts/install-task.sh /caminho/do/projeto ...`): cria `.vscode/tasks.json` com uma task `runOn: folderOpen` que roda `scripts/start-bridge.sh` no terminal integrado do Kiro, com QR code. O terminal fecha junto com o Kiro, o que para a ponte. Se já houver uma ponte rodando (outra janela do Kiro), a task sai sem subir uma segunda. Na primeira abertura, o Kiro pede permissão para tasks automáticas: aceite uma vez.

`start-bridge.sh` aceita `KMB_ARGS` (padrão `--tailscale`; use `""` para só rede local) e `KMB_PORT` (padrão 3000).

## Opções e variáveis

| Opção / variável | Efeito |
|---|---|
| `--tailscale` | Publica via Tailscale Serve em HTTPS (acesso de fora de casa) |
| `--no-qr` | Não imprime o QR code no terminal |
| `--no-push` | Desativa as notificações push |
| `--no-auth` | Desativa a autenticação (só em ambiente confiável; não combina com `--tailscale`) |
| `--devices` / `--revoke <id>` / `--revoke-all` | Gerencia dispositivos pareados |
| `PORT` | Porta do servidor (padrão 3000) |
| `TAILSCALE_HTTPS_PORT` | Porta HTTPS do Tailscale Serve (443, 8443 ou 10000) |
| `KMB_CONFIG_DIR` | Diretório de configuração persistente |
| `KMB_IDLE_CONFIRM_MS` | Tempo de confirmação de ociosidade para notificar (padrão 3000) |
| `KMB_ARGS` / `KMB_PORT` | Argumentos e porta usados por `scripts/start-bridge.sh` |

## Segurança

- Um **código de 6 dígitos** é gerado a cada inicialização e exibido no terminal. Ele é de **uso único**: pareia um aparelho e é consumido.
- Tentativas erradas têm limite e bloqueio temporário (rate limiting/lockout).
- A sessão usa cookie **`HttpOnly`** — o token não fica exposto ao JavaScript da página. No modo Tailscale, o cookie também é `Secure` e `SameSite=Lax`.
- Tokens de dispositivos pareados são guardados apenas como **hash SHA-256**, em arquivo com permissão `600`.
- No modo rede local (HTTP puro), o login dura só até o servidor reiniciar e nada é gravado em disco.
- `--no-auth` desativa a autenticação para ambientes totalmente confiáveis. Não exponha a ponte à internet sem o Tailscale (ou equivalente) na frente.

## Solução de problemas

### "No sessions available" / nenhuma sessão disponível

- Confirme que o Kiro está rodando com `--remote-debugging-port=9000`.
- Verifique se há uma sessão de chat/agente aberta no Kiro.
- Aguarde alguns segundos para a descoberta.

### Travado em "Waiting for Kiro..." (Linux/GNOME)

O Kiro inicia um processo filho `dconf watch /system/proxy/` que herda o socket da porta de depuração e sobrevive ao fechamento do Kiro. Ele mantém a porta 9000 ocupada sem responder, e o próximo Kiro não consegue abri-la. O launcher remove esse órfão antes de abrir o Kiro e depois que ele fecha (sem tocar no `dconf` de um Kiro em execução nem em outros programas na porta). Se você abrir o Kiro por outro caminho, o `start-bridge.sh` detecta, remove o órfão e avisa para reabrir o Kiro. Correção manual, com o Kiro fechado: `pkill -f "^dconf watch /system/proxy/"`.

### Não conecta pelo celular

- No modo rede local, celular e computador precisam estar na **mesma rede**.
- Verifique se o firewall libera a porta 3000.
- Use o IP exibido na saída do servidor (não `localhost`).

### Windows: funciona no computador, mas não no celular (mesmo Wi-Fi)

**Causa:** a regra de firewall do Node.js permite apenas redes **Públicas** por padrão. Se a sua rede estiver como **Privada**, o celular não conecta.

**Opção 1 — mudar a rede para Pública (mais fácil):** Configurações → Rede e Internet → clique na sua conexão → em "Tipo de perfil de rede", selecione **Rede pública**.

**Opção 2 — ajustar a regra do firewall (melhor para rede doméstica):** rode como Administrador:

```cmd
netsh advfirewall firewall set rule name="Node.js JavaScript Runtime" new profile=private,public
```

### Linux: firewall bloqueando

```bash
# UFW (Ubuntu, Arch etc.)
sudo ufw allow 3000/tcp

# Ou com iptables
sudo iptables -A INPUT -p tcp --dport 3000 -j ACCEPT
```

## Créditos e licença

- **Projeto original:** [4regab/kiro-mobile-bridge](https://github.com/4regab/kiro-mobile-bridge), de **James Gabriele ([@4regab](https://github.com/4regab))** — a base, a interface, a conexão via CDP e a autenticação por código são dele.
- **Este fork:** mantido por **Pablo Moreira Santos ([@Pablo-M-Santos](https://github.com/Pablo-M-Santos))**, com as melhorias listadas em [Quem fez o quê](#quem-fez-o-quê): Tailscale, QR code, PWA, notificações push, dispositivos pareados, inicialização automática no Linux e ajustes de desempenho/sessão.

Licença **MIT** — veja o arquivo [LICENSE](LICENSE), que mantém o copyright do autor original.
