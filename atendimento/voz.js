(() => {
  const start = document.getElementById("voz-iniciar");
  const stop = document.getElementById("voz-parar");
  const status = document.getElementById("voz-status");
  const unavailable = "Voz indisponível no momento. Experimente a simulação em texto nesta página.";
  let current;

  function display(state, text) {
    document.documentElement.dataset.voz = state;
    start.disabled = state !== "pronta";
    stop.hidden = !current;
    stop.disabled = Boolean(current?.closing);
    status.textContent = text;
  }

  async function check(message) {
    const supported = window.isSecureContext && navigator.mediaDevices?.getUserMedia
      && window.RTCPeerConnection && location.protocol !== "file:";
    if (!supported) return display("indisponivel", unavailable);
    display("conectando", message || "Verificando a disponibilidade da voz…");
    try {
      const res = await fetch("/api/voz", { signal: AbortSignal.timeout(4000) });
      const config = res.ok && await res.json();
      if (config?.disponivel === true) {
        return display("pronta", message || "Converse com a IA por até 90 segundos. Use dados fictícios.");
      }
    } catch {}
    display("indisponivel", message ? message + " " + unavailable : unavailable);
  }

  function release(call, message) {
    if (call !== current) return;
    current = null;
    clearTimeout(call.timer);
    call.abort.abort();
    call.stream?.getTracks().forEach(track => track.stop());
    call.peer?.close();
    call.audio.srcObject = null;
    call.audio.remove();
    check(message);
  }

  function finish(call) {
    if (!call || call !== current || call.closing) return;
    if (!call.started || call.channel.readyState !== "open") {
      return release(call, "Conexão cancelada.");
    }
    call.closing = true;
    call.stream.getTracks().forEach(track => { track.enabled = false; });
    call.audio.pause();
    display("ativa", "Encerrando a conversa…");
    clearTimeout(call.timer);
    call.timer = setTimeout(() => release(call, "O servidor não confirmou o encerramento."), 5000);
    call.channel.send(JSON.stringify({ type: "session.close" }));
  }

  async function collectIce(peer, signal) {
    await peer.setLocalDescription(await peer.createOffer());
    if (peer.iceGatheringState === "complete") return;
    await new Promise((resolve, reject) => {
      signal.throwIfAborted();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      peer.addEventListener("icegatheringstatechange", () => {
        if (peer.iceGatheringState === "complete") resolve();
      }, { signal });
    });
  }

  function onEvent(call, data) {
    if (current !== call) return;
    let event;
    try { event = JSON.parse(data); } catch { return; }
    if (event.type === "session.started" && !call.started) {
      call.started = true;
      display("ativa", "Microfone ligado. Fale com a IA da JCC como se fosse cliente da oficina.");
    } else if (event.type === "session.closed") {
      release(call, "Conversa encerrada. Para continuar, escolha Falar com Victor.");
    } else if (event.type === "error") {
      release(call, "Falha na sessão. Experimente a simulação em texto.");
    }
  }

  async function begin() {
    if (current || start.disabled) return;
    const call = { abort: new AbortController(), audio: new Audio() };
    current = call;
    display("conectando", "Permita o uso do microfone para começar.");
    call.timer = setTimeout(() => release(call, "Tempo de conexão esgotado."), 35000);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      if (current !== call) return stream.getTracks().forEach(track => track.stop());
      call.stream = stream;
      display("conectando", "Conectando à IA da JCC…");
      const peer = call.peer = new RTCPeerConnection();
      const channel = call.channel = peer.createDataChannel("oai-events");
      const signal = call.abort.signal;
      channel.onmessage = event => onEvent(call, event.data);
      channel.onclose = () => release(call, "Conexão interrompida. Encerramento sem confirmação.");
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "failed") release(call, "Conexão de voz interrompida.");
      };
      peer.ontrack = ({ track }) => {
        if (current !== call) return;
        call.audio.srcObject = new MediaStream([track]);
        call.audio.play().catch(() => {
          if (current !== call || call.closing) return;
          call.audio.controls = true;
          call.audio.setAttribute("aria-label", "Ouvir a IA");
          status.after(call.audio);
          display("ativa", "Selecione reproduzir para ouvir a IA.");
        });
      };
      for (const track of stream.getAudioTracks()) {
        peer.addTrack(track, stream);
        track.onended = () => finish(call);
      }
      await collectIce(peer, signal);
      const response = await fetch("/api/voz", {
        method: "POST", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sdp: peer.localDescription.sdp }),
      });
      if (!response.ok) throw Error("session");
      const answer = await response.json();
      signal.throwIfAborted();
      clearTimeout(call.timer);
      call.timer = setTimeout(() => finish(call), Math.min(answer.segundos, 90) * 1000);
      await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    } catch (error) {
      release(call, error.name === "NotAllowedError"
        ? "Microfone sem permissão. Experimente a simulação em texto."
        : "Não foi possível conectar a voz. Experimente a simulação em texto.");
    }
  }

  start.addEventListener("click", begin);
  stop.addEventListener("click", () => finish(current));
  window.addEventListener("pagehide", () => {
    if (!current) return;
    finish(current);
    if (current) release(current, "Conversa interrompida ao sair da página.");
  });
  check();
})();
