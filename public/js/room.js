const roomId = document.getElementById("roomId").value;
const ticket = document.getElementById("ticket").value;

// Connect after the camera is ready, including on the first visit.
const socket = io({
    autoConnect: false,
    auth: { ticket: ticket }
});

const peerConnections = new Map();
const pendingIceCandidates = new Map();
const videoGrid = document.getElementById("videoGrid");
const localVideo = document.getElementById("localVideo");
const muteButton = document.getElementById("muteButton");
const cameraButton = document.getElementById("cameraButton");
const leaveButton = document.getElementById("leaveButton");
const shareButton = document.getElementById("shareButton");
const endButton = document.getElementById("endButton");
const sharingUsers = new Set();
let screenTrack;
let localStream;
let leaving = false;

// Copy only the invitation URL, never the host key.
const copyButton = document.getElementById("copyButton");
const copyMessage = document.getElementById("copyMessage");
let copyTimer;

copyButton.addEventListener("click", async function () {
    const link = window.location.origin + "/room/" + roomId;
    try {
        await navigator.clipboard.writeText(link);
        copyMessage.style.display = "block";
        clearTimeout(copyTimer);
        copyTimer = setTimeout(function () {
            copyMessage.style.display = "none";
        }, 2000);
    } catch (error) {
        window.prompt("Copy this invitation link:", link);
    }
});

// Sidebar tabs
const chatTab = document.getElementById("chatTab");
const participantsTab = document.getElementById("participantsTab");
const chatPanel = document.getElementById("chatPanel");
const participantsPanel = document.getElementById("participantsPanel");

chatTab.addEventListener("click", function () {
    chatPanel.style.display = "flex";
    participantsPanel.style.display = "none";
    chatTab.classList.add("active");
    participantsTab.classList.remove("active");
});

participantsTab.addEventListener("click", function () {
    participantsPanel.style.display = "flex";
    chatPanel.style.display = "none";
    participantsTab.classList.add("active");
    chatTab.classList.remove("active");
});

function showParticipants(participants) {
    const list = document.getElementById("participantsList");
    list.textContent = "";
    document.getElementById("participantCount").textContent = participants.length;

    sharingUsers.clear();
    for (const participant of participants) {
        const item = document.createElement("li");
        const name = document.createElement("span");
        name.textContent = participant.userName;
        if (participant.isHost) {
            name.textContent += " (Host)";
        }
        item.appendChild(name);

        if (endButton && !participant.isHost) {
            const remove = document.createElement("button");
            remove.className = "remove-button";
            remove.textContent = "Remove";
            remove.onclick = function () {
                if (confirm("Remove " + participant.userName + " from the meeting?")) {
                    socket.emit("remove-participant", participant.socketId);
                }
            };
            item.appendChild(remove);
        }
        list.appendChild(item);

        // Show the full shared screen without cropping its edges.
        if (participant.sharing) {
            sharingUsers.add(participant.socketId);
        }
        const video = document.getElementById("video-" + participant.socketId);
        if (video) {
            video.classList.toggle("sharing", participant.sharing);
        }
    }
}

socket.on("participants-update", showParticipants);

// Chat
const messageInput = document.getElementById("messageInput");
const sendButton = document.getElementById("sendButton");
const chatMessages = document.getElementById("chatMessages");

sendButton.addEventListener("click", function () {
    const message = messageInput.value.trim();
    if (!message || !socket.connected) {
        return;
    }
    socket.emit("send-message", { message: message });
    messageInput.value = "";
});

function showMessage(data) {
    const line = document.createElement("p");
    line.textContent = data.userName + ": " + data.message;
    chatMessages.appendChild(line);
    chatMessages.scrollTop = chatMessages.scrollHeight;
}

socket.on("receive-message", showMessage);

socket.on("previous-messages", (messages) => {
    chatMessages.textContent = "";
    messages.forEach(showMessage);
});

// Meeting controls
muteButton.addEventListener("click", function () {
    const microphone = localStream.getAudioTracks()[0];
    microphone.enabled = !microphone.enabled;
    muteButton.textContent = microphone.enabled ? "🎤 Mute" : "🎤 Unmute";
});

cameraButton.addEventListener("click", function () {
    const camera = localStream.getVideoTracks()[0];
    camera.enabled = !camera.enabled;
    cameraButton.textContent = camera.enabled ? "📷 Camera" : "📷 Start Camera";
});

// The server checks the host ticket before accepting either host action.
if (endButton) {
    endButton.onclick = function () {
        if (confirm("End this meeting for everyone and delete the room?")) {
            endButton.disabled = true;
            socket.emit("end-meeting");
        }
    };
}

socket.on("end-failed", () => {
    if (endButton) {
        endButton.disabled = false;
        alert("Could not end the meeting. Please try again.");
    }
});

function returnHome(message) {
    stopMeeting();
    alert(message);
    window.location.replace("/");
}

socket.on("removed-from-room", () => {
    returnHome("The host removed you from this meeting.");
});

socket.on("meeting-ended", () => {
    returnHome("The host ended this meeting.");
});

socket.on("connect", () => {
    if (endButton) {
        endButton.disabled = false;
    }
    if (navigator.mediaDevices.getDisplayMedia) {
        shareButton.disabled = false;
    } else {
        shareButton.title = "Screen sharing is unavailable in this browser.";
    }
});

// Switch the outgoing video only. The microphone keeps its mute setting.
async function changeVideo(track) {
    for (const peer of peerConnections.values()) {
        for (const sender of peer.getSenders()) {
            if (sender.track && sender.track.kind === "video") {
                try {
                    await sender.replaceTrack(track);
                } catch (error) {
                    if (peer.signalingState !== "closed") {
                        throw error;
                    }
                }
            }
        }
    }
}

async function stopSharing() {
    if (!screenTrack) {
        return;
    }
    shareButton.disabled = true;
    screenTrack.onended = null;
    screenTrack.stop();
    screenTrack = null;
    localVideo.srcObject = localStream;
    localVideo.classList.remove("sharing");
    shareButton.classList.remove("sharing");
    shareButton.textContent = "🖥️ Share Screen";
    cameraButton.disabled = false;
    if (socket.connected) {
        socket.emit("screen-sharing", false);
    }
    try {
        await changeVideo(localStream.getVideoTracks()[0]);
    } catch (error) {
        alert("Could not restore the camera. Please rejoin the meeting.");
    }
    shareButton.disabled = !socket.connected;
}

shareButton.addEventListener("click", async function () {
    if (screenTrack) {
        await stopSharing();
        return;
    }

    shareButton.disabled = true;
    const connectionId = socket.id;
    try {
        const screen = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false
        });
        const track = screen.getVideoTracks()[0];
        if (leaving || !socket.connected || socket.id !== connectionId) {
            track.stop();
            return;
        }

        screenTrack = track;
        screenTrack.onended = stopSharing;
        localVideo.srcObject = screen;
        localVideo.classList.add("sharing");
        cameraButton.disabled = true;
        shareButton.textContent = "Stop Sharing";
        shareButton.classList.add("sharing");
        socket.emit("screen-sharing", true);
        await changeVideo(track);
    } catch (error) {
        await stopSharing();
        if (error.name !== "NotAllowedError" && error.name !== "AbortError") {
            alert("Could not share the screen. Please check your browser permissions.");
        }
    } finally {
        shareButton.disabled = !socket.connected;
    }
});

// One connection handles both audio and video for each participant.
function createPeerConnection(id) {
    const peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });
    peerConnections.set(id, peer);

    // A participant joining during a share also receives the screen.
    const videoTrack = screenTrack || localStream.getVideoTracks()[0];
    peer.addTrack(videoTrack, localStream);
    peer.addTrack(localStream.getAudioTracks()[0], localStream);

    const remoteStream = new MediaStream();
    peer.ontrack = (event) => {
        if (peerConnections.get(id) !== peer) {
            return;
        }
        remoteStream.addTrack(event.track);

        // Both tracks share one video element.
        if (document.getElementById("video-" + id)) {
            return;
        }
        const box = document.createElement("div");
        box.className = "video-box";

        const video = document.createElement("video");
        video.id = "video-" + id;
        video.classList.toggle("sharing", sharingUsers.has(id));
        video.autoplay = true;
        video.playsInline = true;
        video.srcObject = remoteStream;
        box.appendChild(video);
        videoGrid.appendChild(box);

        // Some browsers require a click before playing audio.
        video.play().catch(() => {
            video.controls = true;
        });
    };

    peer.onicecandidate = (event) => {
        if (event.candidate && socket.connected && peerConnections.get(id) === peer) {
            socket.emit("webrtc-ice-candidate", {
                targetSocketId: id,
                candidate: event.candidate
            });
        }
    };
    return peer;
}

function removePeer(id) {
    const peer = peerConnections.get(id);
    if (peer) {
        peerConnections.delete(id);
        peer.close();
    }
    pendingIceCandidates.delete(id);

    const video = document.getElementById("video-" + id);
    if (video) {
        video.srcObject = null;
        video.parentElement.remove();
    }
}

// ICE candidates can arrive before the offer or answer.
async function addCandidate(peer, candidate) {
    try {
        await peer.addIceCandidate(candidate);
    } catch (error) {
        console.error("Could not add ICE candidate:", error);
    }
}

socket.on("webrtc-ice-candidate", (data) => {
    const peer = peerConnections.get(data.from);
    if (peer && peer.remoteDescription) {
        addCandidate(peer, data.candidate);
        return;
    }
    if (!pendingIceCandidates.has(data.from)) {
        pendingIceCandidates.set(data.from, []);
    }
    pendingIceCandidates.get(data.from).push(data.candidate);
});

async function setRemote(id, peer, description) {
    await peer.setRemoteDescription(description);
    if (peerConnections.get(id) !== peer) {
        return;
    }
    const candidates = pendingIceCandidates.get(id) || [];
    pendingIceCandidates.delete(id);
    for (const candidate of candidates) {
        await addCandidate(peer, candidate);
    }
}

// Existing participants send offers.
socket.on("user-joined", async (data) => {
    const id = data.socketId;
    if (peerConnections.has(id)) {
        return;
    }
    const peer = createPeerConnection(id);
    try {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        if (peerConnections.get(id) === peer) {
            socket.emit("webrtc-offer", {
                targetSocketId: id,
                offer: peer.localDescription
            });
        }
    } catch (error) {
        removePeer(id);
        console.error("Could not create offer:", error);
    }
});

// The new participant answers each offer.
socket.on("webrtc-offer", async (data) => {
    const id = data.from;
    if (peerConnections.has(id)) {
        return;
    }
    const peer = createPeerConnection(id);
    try {
        await setRemote(id, peer, data.offer);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        if (peerConnections.get(id) === peer) {
            socket.emit("webrtc-answer", {
                targetSocketId: id,
                answer: peer.localDescription
            });
        }
    } catch (error) {
        removePeer(id);
        console.error("Could not answer offer:", error);
    }
});

socket.on("webrtc-answer", async (data) => {
    const peer = peerConnections.get(data.from);
    if (!peer || peer.signalingState !== "have-local-offer") {
        return;
    }
    try {
        await setRemote(data.from, peer, data.answer);
    } catch (error) {
        removePeer(data.from);
        console.error("Could not receive answer:", error);
    }
});

socket.on("user-left", (data) => {
    removePeer(data.socketId);
});

socket.on("disconnect", (reason) => {
    shareButton.disabled = true;
    if (endButton) {
        endButton.disabled = true;
    }
    for (const id of peerConnections.keys()) {
        removePeer(id);
    }
    pendingIceCandidates.clear();
    showParticipants([]);
    stopSharing();
    if (reason === "io server disconnect" && !leaving) {
        returnHome("This meeting connection has closed.");
    }
});

function stopMeeting() {
    leaving = true;
    socket.disconnect();
    if (screenTrack) {
        screenTrack.stop();
        screenTrack = null;
    }
    if (localStream) {
        for (const track of localStream.getTracks()) {
            track.stop();
        }
    }
    localVideo.srcObject = null;
}

leaveButton.addEventListener("click", function () {
    stopMeeting();
    window.location.replace("/");
});

window.addEventListener("pagehide", stopMeeting);
window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
        window.location.replace("/");
    }
});

socket.on("connect_error", (error) => {
    if (!socket.active) {
        stopMeeting();
        alert(error.message);
        window.location.replace("/");
    }
});

async function startMeeting() {
    try {
        localStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: true
        });
    } catch (error) {
        alert("Allow camera and microphone access and use HTTPS or localhost. Then reload the page.");
        return;
    }
    if (leaving) {
        stopMeeting();
        return;
    }
    localVideo.srcObject = localStream;
    muteButton.disabled = false;
    cameraButton.disabled = false;
    socket.connect();
}

startMeeting();
