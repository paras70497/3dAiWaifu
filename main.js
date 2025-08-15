import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// ========== CONFIGURATION ==========
// Change these values as needed
const GLB_MODEL_PATH = 'model.glb'; // Change this to your GLB file path
const ELEVENLABS_API_KEY = 'sk_4484b4b961f12e98d1f78327cd61151e045a6c5307eb6ef8'; // Your ElevenLabs API key
const ELEVENLABS_VOICE_ID = 'JVVJ6VsnUPJAdfGmEBGP'; // User-selected voice ID

// Global variables for scene objects
let scene, camera, renderer;

// Blink configuration
const BLINK_MIN_SEC = 2.5; // base min interval
const BLINK_MAX_SEC = 5.0; // base max interval
const BLINK_SMILE_MULT = 1.2; // legacy; see BLINK_MULT_BY_EMO below

// Emotion-specific blink multipliers (lower = more frequent blinks)
const BLINK_MULT_BY_EMO = {
    smile: 1.2,
    angry: 0.85,
    sad: 1.15,
    surprised: 0.9,
    neutral: 1.0
};

// Framing: positive values push the character lower on screen by aiming slightly above
const HEAD_LOOKAT_OFFSET_Y = 0.06; // reduced so face stays in view
// Background image (place your image file in the project root or change this path)
const BACKGROUND_IMAGE_URL = 'background.jpg';

// ========== GLB MODEL & ANIMATION VARIABLES ==========
let model = null; // Store the loaded GLB model
let mixer = null; // Animation mixer for idle animations
let clock = new THREE.Clock(); // Clock for animation timing
let faceMeshes = []; // Store all face meshes with morph targets
let headTarget = null; // World-space target for the head/face
let cameraFocusDistance = 0.45; // Distance from head when focused (closer)
let availableMorphNames = []; // Union of all morph target names

// Emotion system state
let currentEmotion = 'neutral';
let activeEmotionValues = {}; // morphName -> current influence
let targetEmotionValues = {}; // morphName -> target influence
let allEmotionMorphNames = new Set(); // track morphs used by emotions
const EMOTION_LERP_SPEED = 6; // higher = faster response

// Enhanced idle animation variables
let idleTime = 0;
let headSwayPhase = 0;
let breathingPhase = 0;

// Mouse tracking for head movement
let mouseX = 0;
let mouseY = 0;
let targetHeadRotationY = 0;
let targetHeadRotationX = 0;

// Blinking animation
let blinkTimer = 0;
let nextBlinkTime = 0; // will be scheduled

// Audio and lip sync variables
let currentAudio = null;
let isPlaying = false;
let phonemeData = null;
let audioStartTime = 0;
let lipSyncInterval = null; // For controlling lip sync updates
let emotionResetTimeout = null; // timer to auto-reset after speech

// Voice recognition variables
let recognition = null;
let isListening = false;
let transcribedText = ''; // This will store the user's speech
// Ordered speech queue
let messageQueue = [];

// Wait for DOM to be fully loaded
window.addEventListener('DOMContentLoaded', () => {
    console.log('DOM loaded');
    initThreeJS();
    setupMouseTracking();
    setupVoiceRecognition();
    addUIControls();
    scheduleNextBlink();
});

function initThreeJS() {
    console.log('Three.js loaded:', typeof THREE !== 'undefined');
    console.log('GLTFLoader loaded:', typeof GLTFLoader !== 'undefined');
    
    scene = new THREE.Scene();
    // Load optional background image
    try {
        const texLoader = new THREE.TextureLoader();
        texLoader.load(
            BACKGROUND_IMAGE_URL,
            (tex) => {
                // Use sRGB encoding for correct colors when available
                if (THREE && THREE.sRGBEncoding !== undefined) tex.encoding = THREE.sRGBEncoding;
                tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
                scene.background = tex;
                console.log('Background image loaded from', BACKGROUND_IMAGE_URL);
            },
            undefined,
            (err) => {
                console.warn('Could not load background image:', BACKGROUND_IMAGE_URL, err);
            }
        );
    } catch (e) {
        console.warn('TextureLoader not available or failed to load background image', e);
    }
    camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
    renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("webgl"), antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(0x333333);
    
    // Improve rendering quality for better zoom experience
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); // Better quality
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // Add ambient light for better visibility
    const ambientLight = new THREE.AmbientLight(0x404040, 0.8);
    scene.add(ambientLight);

    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.position.set(1, 1, 1).normalize();
    light.castShadow = true; // Enable shadows for better quality
    light.shadow.mapSize.width = 2048;
    light.shadow.mapSize.height = 2048;
    scene.add(light);

    camera.position.set(0, 1.5, 2);
    camera.lookAt(0, 1 + HEAD_LOOKAT_OFFSET_Y, 0);

    // Camera zoom/movement locked - no user control

    // Start the animation loop
    animate();

    // Load GLB model
    console.log('Attempting to load GLB model...');
    document.getElementById('loading').textContent = 'Loading GLB model...';
    
    const loader = new GLTFLoader();

    loader.load(
        GLB_MODEL_PATH,
        (gltf) => {
            console.log('GLB model loaded successfully!', gltf);
            
            model = gltf.scene; // Store model globally
            model.position.y = -0.25; // Slightly lower the model without hiding the face
            model.rotation.y = Math.PI; // Face camera
            scene.add(model);
            document.getElementById('loading').textContent = 'GLB loaded successfully!';
            
            // Initialize animation mixer for idle animations
            mixer = new THREE.AnimationMixer(model);
            
            // Find and store all face meshes with morph targets
            findFaceMeshes(model);
            
            // Reset mouth to neutral position on load
            resetMouthShape();
            
            // Initialize idle pose to prevent T-pose
            initializeIdlePose();

            // Find head bone and focus camera on face (closer)
            findHeadBone();
            focusOnHead(0.45); // tighter close-up distance
            
            // Hide loading indicator after model loads
            document.getElementById('loading').style.display = 'none';
            
            console.log('Found face meshes:', faceMeshes.length);
            // Initialize emotion state at neutral
            setEmotion('neutral');
        },
        (progress) => {
            console.log('Loading progress:', progress);
            if (progress.total > 0) {
                const percent = (progress.loaded / progress.total * 100).toFixed(0);
                document.getElementById('loading').textContent = `Loading: ${percent}%`;
            }
        },
        (error) => {
            console.error('Error loading model:', error);
            document.getElementById('loading').textContent = 'Failed to load model. Check console for details.';
            
            // Add a simple fallback cube only if model fails
            const geometry = new THREE.BoxGeometry(1, 2, 0.5);
            const material = new THREE.MeshLambertMaterial({ color: 0x00ff00 });
            const cube = new THREE.Mesh(geometry, material);
            cube.position.set(0, 1, 0);
            scene.add(cube);
            console.log('Added fallback cube - GLB failed to load');
        }
    );

    // Handle window resize
    window.addEventListener('resize', () => {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    });
}

// ========== FIND FACE MESHES WITH MORPH TARGETS ==========
function findFaceMeshes(object) {
    faceMeshes = [];
    const nameSet = new Set();
    
    object.traverse((child) => {
        if (child.isMesh && child.morphTargetDictionary && child.morphTargetInfluences) {
            console.log('Found mesh with morph targets:', child.name);
            console.log('Available morph targets:', Object.keys(child.morphTargetDictionary));
            faceMeshes.push(child);
            Object.keys(child.morphTargetDictionary).forEach(k => nameSet.add(k));
        }
    });
    
    if (faceMeshes.length === 0) {
        console.warn('No meshes with morph targets found!');
    }

    availableMorphNames = Array.from(nameSet);
    if (availableMorphNames.length) {
        console.log('Collected available morph names (union):', availableMorphNames);
    }
}

// ========== MOUSE TRACKING FOR HEAD MOVEMENT ==========
function setupMouseTracking() {
    document.addEventListener('mousemove', (event) => {
        // Normalize mouse position to -1 to 1 range
        mouseX = (event.clientX / window.innerWidth) * 2 - 1;
        mouseY = -(event.clientY / window.innerHeight) * 2 + 1;
        
        // Convert to head rotation targets (reduced sensitivity)
        targetHeadRotationY = mouseX * 0.3; // Horizontal head turn
        targetHeadRotationX = mouseY * 0.2; // Vertical head tilt
    });
}

function scheduleNextBlink() {
    // Adjust interval based on emotion
    const mult = BLINK_MULT_BY_EMO[currentEmotion] ?? 1.0;
    const min = BLINK_MIN_SEC * mult;
    const max = BLINK_MAX_SEC * mult;
    nextBlinkTime = Math.random() * (max - min) + min;
}

// ========== VOICE RECOGNITION SETUP ==========
function setupVoiceRecognition() {
    if ('webkitSpeechRecognition' in window) {
        recognition = new webkitSpeechRecognition();
    recognition.continuous = true; // keep listening for multiple utterances
        recognition.interimResults = false;
        recognition.lang = 'en-US';
        
        recognition.onstart = () => {
            isListening = true;
            console.log('Voice recognition started');
            document.getElementById('voiceBtn').textContent = '🔴';
            document.getElementById('voiceBtn').style.background = 'linear-gradient(135deg, #ff4757 0%, #c44569 100%)';
        };
        
        recognition.onresult = (event) => {
            const transcript = event.results[0][0].transcript;
            transcribedText = transcript; // Store for external use
            console.log('Transcribed text:', transcribedText);
            // Generate a tsundere reply with predetermined emotion
            (async () => {
                const response = generateReply(transcribedText);
                console.log('Generated tsundere response:', response);
                if (typeof response === 'object' && response.text && response.emotion) {
                    enqueueSpeech(response.text, response.emotion);
                } else {
                    // Fallback if somehow we get just text
                    const outEmotion = await classifyOutgoingEmotion(response, transcribedText);
                    enqueueSpeech(response, outEmotion);
                }
            })();
        };
        
        recognition.onend = () => {
            isListening = false;
            document.getElementById('voiceBtn').textContent = '🎤';
            document.getElementById('voiceBtn').style.background = 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)';
        };
        
        recognition.onerror = (event) => {
            console.error('Speech recognition error:', event.error);
            isListening = false;
            document.getElementById('voiceBtn').textContent = '🎤';
            document.getElementById('voiceBtn').style.background = 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)';
        };
    } else {
        console.warn('Speech recognition not supported');
    }
}

// ========== UI CONTROLS ==========
function addUIControls() {
    // Create modern text input container at bottom with voice button integrated
    const textContainer = document.createElement('div');
    textContainer.style.cssText = `
        position: fixed;
        bottom: 20px;
        left: 50%;
        transform: translateX(-50%);
        width: 85%;
        max-width: 700px;
        background: linear-gradient(135deg, rgba(15,15,35,0.95), rgba(30,30,60,0.95));
        backdrop-filter: blur(20px);
        padding: 18px;
        border-radius: 16px;
        border: 1px solid rgba(255,255,255,0.1);
        box-shadow: 0 8px 32px rgba(0,0,0,0.3);
        display: flex;
        gap: 12px;
        align-items: center;
    `;
    
    // Voice input button (moved to left side)
    const voiceBtn = document.createElement('button');
    voiceBtn.id = 'voiceBtn';
    voiceBtn.textContent = '🎤';
    voiceBtn.style.cssText = `
        padding: 14px;
        background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
        color: white;
        border: none;
        border-radius: 12px;
        cursor: pointer;
        font-size: 18px;
        min-width: 50px;
        height: 50px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: all 0.3s ease;
        box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4);
    `;
    voiceBtn.onclick = toggleVoiceRecognition;
    
    // Add hover effects via JavaScript
    voiceBtn.addEventListener('mouseenter', () => {
        voiceBtn.style.transform = 'translateY(-2px)';
        voiceBtn.style.boxShadow = '0 6px 20px rgba(102, 126, 234, 0.6)';
    });
    voiceBtn.addEventListener('mouseleave', () => {
        voiceBtn.style.transform = 'translateY(0)';
        voiceBtn.style.boxShadow = '0 4px 15px rgba(102, 126, 234, 0.4)';
    });
    
    // Text input field with modern styling
    const textInput = document.createElement('input');
    textInput.id = 'textInput';
    textInput.type = 'text';
    textInput.placeholder = 'Talk at your own risk she gets mad easily..';
    textInput.style.cssText = `
        flex: 1;
        padding: 14px 18px;
        border: 2px solid rgba(255,255,255,0.1);
        border-radius: 12px;
        background: rgba(255,255,255,0.05);
        color: white;
        font-size: 16px;
        outline: none;
        transition: all 0.3s ease;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    `;
    
    // Add focus effects for text input
    textInput.addEventListener('focus', () => {
        textInput.style.borderColor = 'rgba(102, 126, 234, 0.8)';
        textInput.style.background = 'rgba(255,255,255,0.08)';
        textInput.style.boxShadow = '0 0 0 3px rgba(102, 126, 234, 0.2)';
    });
    textInput.addEventListener('blur', () => {
        textInput.style.borderColor = 'rgba(255,255,255,0.1)';
        textInput.style.background = 'rgba(255,255,255,0.05)';
        textInput.style.boxShadow = 'none';
    });
    
    // Send button with modern gradient
    const sendBtn = document.createElement('button');
    sendBtn.textContent = '💬';
    sendBtn.style.cssText = `
        padding: 14px 18px;
        background: linear-gradient(135deg, #ff6b6b 0%, #ee5a24 100%);
        color: white;
        border: none;
        border-radius: 12px;
        cursor: pointer;
        font-size: 18px;
        min-width: 60px;
        height: 50px;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: all 0.3s ease;
        box-shadow: 0 4px 15px rgba(255, 107, 107, 0.4);
        font-weight: 600;
    `;
    
    // Add hover effects for send button
    sendBtn.addEventListener('mouseenter', () => {
        sendBtn.style.transform = 'translateY(-2px)';
        sendBtn.style.boxShadow = '0 6px 20px rgba(255, 107, 107, 0.6)';
    });
    sendBtn.addEventListener('mouseleave', () => {
        sendBtn.style.transform = 'translateY(0)';
        sendBtn.style.boxShadow = '0 4px 15px rgba(255, 107, 107, 0.4)';
    });


    // Handle text input
    const handleTextInput = () => {
        const text = textInput.value.trim();
        if (text) {
            const response = generateReply(text);
            if (typeof response === 'object' && response.text && response.emotion) {
                // Use the predetermined tsundere emotion and text
                enqueueSpeech(response.text, response.emotion);
            } else {
                // Fallback if somehow we get just text
                classifyOutgoingEmotion(response, text).then((emo) => {
                    enqueueSpeech(response, emo);
                });
            }
            textInput.value = '';
        }
    };
    
    sendBtn.onclick = handleTextInput;
    textInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') {
            handleTextInput();
        }
    });
    
    // Assemble the container: voice button + text input + send button
    textContainer.appendChild(voiceBtn);
    textContainer.appendChild(textInput);
    textContainer.appendChild(sendBtn);
    document.body.appendChild(textContainer);

    // Keyboard shortcuts removed - using mouse wheel zoom instead
    window.addEventListener('keydown', (e) => {
        // Additional keyboard shortcuts can be added here if needed
    });
}

// Queue helpers to ensure responses in order
function enqueueSpeech(text, emotion) {
    if (!text || !text.trim()) return;
    messageQueue.push({ text: text.trim(), emotion });
    processSpeechQueue();
}

function processSpeechQueue() {
    if (isPlaying) return; // busy; wait until current finishes
    const next = messageQueue.shift();
    if (!next) return;
    speakText(next.text, { forcedEmotion: next.emotion });
}

// Tsundere Lilly personality reply generator
function generateReply(userText, detectedEmotion) {
    const t = (userText || '').toLowerCase().trim();
    
    // Topic detection with tsundere-specific patterns
    const isGreet = /\b(hi|hello|hey|yo|hi there|good\s(morning|afternoon|evening)|howdy|greetings)\b/.test(t);
    const isThanks = /\b(thanks|thank you|thank u|thx|appreciate)\b/.test(t);
    const isQuestion = /\?\s*$/.test(t);
    const isHowAreYou = /\b(how are you|how('s| is) it going|what'?s up|how('?s| have) you been|how do you feel)\b/.test(t);
    const isCompliment = /\b(cute|pretty|beautiful|nice|smart|clever|awesome|amazing|cool|good|great|love|like)\b/.test(t);
    const isGift = /\b(gift|present|bought|made|brought|got|have something|for you)\b/.test(t);
    const isFood = /\b(food|eat|hungry|snack|meal|dinner|lunch|breakfast|cook|bake)\b/.test(t);
    const isMiss = /\b(miss|missed|missing|haven'?t seen|long time|been a while)\b/.test(t);
    const isHelp = /\b(help|assist|advice|suggestion|guide|need you|support)\b/.test(t);
    const isAboutMe = /\b(tell me about (yourself|you)|who are you|what are you|your name)\b/.test(t);
    
    // Pick random response from array for variety
    function pickRandom(array) {
        return array[Math.floor(Math.random() * array.length)];
    }
    
    // Each response object has text and emotion for consistent mapping
    // Emotion values: 'angry' (default tsundere), 'smile' (rare affection), 'sad' (flustered/embarrassed)
    
    // Introduction - who is Lilly
    if (isAboutMe) {
        return {
            text: pickRandom([
                "I-I'm Lilly! 19 years old! Not that you asked or anything...",
                "Hmph! I'm Lilly. Why do you care anyway?",
                "L-Lilly... that's my name. D-Don't wear it out, baka!",
                "I'm Lilly! But it's not like I wanted to introduce myself to you or anything!"
            ]),
            emotion: 'angry'  // Classic tsundere introduction
        };
    }
    
    // Greeting responses
    if (isGreet) {
        if (isHowAreYou) {
            return {
                text: pickRandom([
                    "Hmph! I'm fine! Not like you really care anyway...",
                    "W-Why are you asking how I am? I-It's not like we're friends or anything...",
                    "I'm... I'm okay I guess. Not that it matters to you!",
                    "D-Don't just casually ask me how I'm doing, baka!"
                ]),
                emotion: 'angry'  // Classic tsundere deflection
            };
        }
        return {
            text: pickRandom([
                "Oh, it's you again. What do you want this time?",
                "Don't think I'm happy to see you or anything, b-baka!",
                "Hmph! Took you long enough to say hello.",
                "I-I wasn't waiting for you to talk to me or anything!"
            ]),
            emotion: 'angry'  // Standard tsundere greeting
        };
    }
    
    // Thanks responses - briefly shows happiness before reverting
    if (isThanks) {
        return {
            text: pickRandom([
                "I-It's not like I did it for you specifically! Don't get the wrong idea!",
                "D-Don't mention it... seriously, don't!",
                "Hmph! I just happened to help, that's all. Don't read into it!",
                "I... I guess you're welcome... or whatever..."
            ]),
            emotion: 'smile'  // Rare genuine smile when thanked
        };
    }
    
    // Compliment responses - flustered/embarrassed
    if (isCompliment) {
        return {
            text: pickRandom([
                "W-What?! Don't say such embarrassing things!",
                "B-Baka! Are you trying to make me blush?!",
                "I-It's not like your compliment makes me h-happy or anything...",
                "D-Don't think I'll fall for your sweet talk! ...but thanks, I guess..."
            ]),
            emotion: 'sad'  // Flustered/embarrassed at compliments
        };
    }
    
    // Gift/present responses - tries to hide happiness
    if (isGift) {
        if (isFood) {
            return {
                text: pickRandom([
                    "Y-You brought food? I mean, I wasn't hungry or anything... but I guess I'll try it.",
                    "Hmph! Don't think this means anything! ...what kind of food is it?",
                    "I didn't ask you to bring me food! ...is it good though?",
                    "B-Baka! Did you make this yourself? N-Not that I care..."
                ]),
                emotion: 'smile'  // Briefly happy about food
            };
        }
        return {
            text: pickRandom([
                "You got this... for me? I-It's not like I wanted a gift or anything!",
                "W-What is this? Don't expect me to be grateful, baka!",
                "A present? Why would you... I mean... t-thanks, I guess.",
                "I-I don't need your gifts! ...but since you already got it, I'll take it."
            ]),
            emotion: 'sad'  // Flustered about receiving gifts
        };
    }
    
    // Miss you responses - classic tsundere denial
    if (isMiss) {
        return {
            text: pickRandom([
                "I-I didn't miss you at all! Don't be ridiculous!",
                "Hmph! I was just fine without you around!",
                "As if I'd notice you were gone! ...but welcome back, I guess.",
                "Don't flatter yourself thinking I was waiting for you or anything!"
            ]),
            emotion: 'angry'  // Classic denial
        };
    }
    
    // Help requests - reluctant assistance
    if (isHelp) {
        return {
            text: pickRandom([
                "You need MY help? Hmph, I guess you can't do anything yourself!",
                "F-Fine! I'll help you. But only because you'd probably mess it up otherwise!",
                "Why should I help you? ...fine, just this once.",
                "D-Don't misunderstand! I'm not helping because I like you or anything!"
            ]),
            emotion: 'angry'  // Reluctant to show kindness
        };
    }
    
    // Questions - annoyed but answers
    if (isQuestion) {
        return {
            text: pickRandom([
                "Why are you asking me that? It's not like I know everything!",
                "Huh? What kind of question is that? Baka!",
                "D-Don't expect me to answer every silly question you have!",
                "Hmph! I might know the answer... but why should I tell you?"
            ]),
            emotion: 'angry'  // Annoyed at being questioned
        };
    }
    
    // Default tsundere responses when nothing else matches
    return {
        text: pickRandom([
            "Hmph! Why are you still talking to me?",
            "B-Baka! Don't think I care what you have to say!",
            "I-It's not like I want to keep this conversation going or anything...",
            "What? I wasn't listening. Say it again... if you want to.",
            "Hmph! Whatever.",
            "D-Don't get the wrong idea about this conversation!",
            "Why are you looking at me like that?!",
            "I-I'm only talking to you because I'm bored!",
            "Don't think this means anything special, got it?",
            "I guess I can spare a few more minutes of my time... not that I want to!"
        ]),
        emotion: 'angry'  // Default tsundere mood
    };
}

// ========== VOICE RECOGNITION CONTROL ==========
function toggleVoiceRecognition() {
    if (!recognition) {
        alert('Speech recognition not supported in this browser');
        return;
    }
    
    if (isListening) {
        recognition.stop();
    } else {
        recognition.start();
    }
}

// ========== TEXT-TO-SPEECH WITH LIP SYNC ==========
async function speakText(text, options = {}) {
    if (isPlaying) {
        console.log('Already playing audio');
        return;
    }
    
    try {
        isPlaying = true;
        console.log('Generating speech for:', text);
        // Use pre-computed outgoing emotion (from AI); fallback to neutral
        const detectedEmotion = options.forcedEmotion || 'neutral';
        console.log('Using emotion for speech:', detectedEmotion);
        setEmotion(detectedEmotion);
        
        // Call ElevenLabs API for TTS with phoneme data
        const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}`, {
            method: 'POST',
            headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
                'xi-api-key': ELEVENLABS_API_KEY
            },
            body: JSON.stringify({
                text: text,
                model_id: 'eleven_monolingual_v1',
                voice_settings: {
                    stability: 0.5,
                    similarity_boost: 0.5
                }
            })
        });
        
        if (!response.ok) {
            throw new Error(`ElevenLabs API error: ${response.status}`);
        }
        
        const audioBlob = await response.blob();
        const audioUrl = URL.createObjectURL(audioBlob);
        
        // Try to get phoneme data (if available)
        try {
            const phonemeResponse = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}/with-timestamps`, {
                method: 'POST',
                headers: {
                    'Accept': 'application/json',
                    'Content-Type': 'application/json',
                    'xi-api-key': ELEVENLABS_API_KEY
                },
                body: JSON.stringify({
                    text: text,
                    model_id: 'eleven_monolingual_v1',
                    voice_settings: {
                        stability: 0.5,
                        similarity_boost: 0.5
                    }
                })
            });
            
            if (phonemeResponse.ok) {
                const phonemeData = await phonemeResponse.json();
                console.log('Phoneme data received:', phonemeData);
            }
        } catch (phonemeError) {
            console.log('Phoneme data not available, using audio analysis fallback');
        }
        
        // Play audio and animate lips
        currentAudio = new Audio(audioUrl);
        currentAudio.onloadedmetadata = () => {
            console.log('Audio loaded, duration:', currentAudio.duration);
        };
        
        currentAudio.onplay = () => {
            audioStartTime = performance.now();
            // Start lip sync animation with better timing control
            startLipSyncAnimation();
        };
        
        currentAudio.onended = () => {
            isPlaying = false;
            if (lipSyncInterval) {
                clearInterval(lipSyncInterval);
                lipSyncInterval = null;
            }
            resetMouthShape();
            URL.revokeObjectURL(audioUrl);
            // Auto-reset emotion after a short delay unless changed
            if (emotionResetTimeout) clearTimeout(emotionResetTimeout);
            emotionResetTimeout = setTimeout(() => {
                if (currentEmotion !== 'neutral') setEmotion('neutral');
            }, 1500);
            // Continue with next queued message if any
            processSpeechQueue();
        };
        
        await currentAudio.play();
        
    } catch (error) {
        console.error('Error in text-to-speech:', error);
        isPlaying = false;
    }
}

// ========== ENHANCED LIP SYNC ANIMATION ==========
function startLipSyncAnimation() {
    if (!model || !currentAudio) return;
    
    // Clear any existing lip sync interval
    if (lipSyncInterval) {
        clearInterval(lipSyncInterval);
    }
    
    // Start lip sync with precise timing (60 FPS for smooth animation)
    lipSyncInterval = setInterval(() => {
        if (!isPlaying || !currentAudio) {
            clearInterval(lipSyncInterval);
            lipSyncInterval = null;
            return;
        }
        
        animateLipSyncFrame();
    }, 1000 / 60); // 60 FPS
}

function animateLipSyncFrame() {
    if (!isPlaying || !currentAudio || !model) return;
    
    const currentTime = currentAudio.currentTime;
    const duration = currentAudio.duration;
    
    if (currentTime >= duration) {
        resetMouthShape();
        return;
    }
    
    // Enhanced mouth animation with better phoneme simulation
    const progress = currentTime / duration;
    const frequency = 8 + Math.sin(progress * Math.PI * 4) * 4; // Variable frequency
    const baseIntensity = Math.sin(currentTime * frequency) * 0.5 + 0.5;
    
    // More realistic phoneme patterns
    const timePhase = currentTime * 2;
    
    // Simulate different mouth shapes with smoother transitions using your model's morph targets
    setMorphTarget('Fcl_MTH_A', Math.max(0, baseIntensity * 0.4 * Math.sin(timePhase)));
    setMorphTarget('Fcl_MTH_I', Math.max(0, Math.sin(timePhase * 1.2) * 0.3));
    setMorphTarget('Fcl_MTH_U', Math.max(0, Math.sin(timePhase * 0.8) * 0.35));
    setMorphTarget('Fcl_MTH_E', Math.max(0, Math.sin(timePhase * 1.5) * 0.25));
    setMorphTarget('Fcl_MTH_O', Math.max(0, Math.sin(timePhase * 0.6) * 0.4));
}

// ========== MORPH TARGET CONTROL ==========
function setMorphTarget(targetName, value) {
    if (faceMeshes.length === 0) return false;
    
    // Clamp value between 0 and 1
    const clampedValue = Math.max(0, Math.min(1, value));
    
    let success = false;
    
    // Apply to all face meshes
    faceMeshes.forEach(mesh => {
        if (mesh.morphTargetDictionary && mesh.morphTargetInfluences) {
            const targetIndex = mesh.morphTargetDictionary[targetName];
            if (targetIndex !== undefined) {
                mesh.morphTargetInfluences[targetIndex] = clampedValue;
                success = true;
            }
        }
    });
    
    return success;
}

// ========== EMOTION SYSTEM ==========
function parseEmotionCommand(text) {
    const t = text.toLowerCase();
    if (/smile|happy|grin|joy/.test(t)) return 'smile';
    if (/angry|mad|rage|furious/.test(t)) return 'angry';
    if (/sad|cry|unhappy|tears?/.test(t)) return 'sad';
    if (/neutral|relax|calm|reset face/.test(t)) return 'neutral';
    return null;
}

function findEmotionMorphs(emotion) {
    // VRoid-like common morph names; we'll soft-match by contains
    const candidates = {
        smile: ['Smile', 'Joy', 'Happy', 'Laugh'],
        angry: ['Angry', 'Frown', 'Sorrow_Angry', 'Ira', 'Mad'],
        sad: ['Sad', 'Sorrow', 'Cry', 'Down']
    }[emotion];
    if (!candidates) return [];
    const found = [];
    const lowerNames = availableMorphNames.map(n => ({ n, l: n.toLowerCase() }));
    candidates.forEach(keyword => {
        const k = keyword.toLowerCase();
        lowerNames.forEach(({ n, l }) => {
            if (l.includes(k)) found.push(n);
        });
    });
    // De-duplicate
    return Array.from(new Set(found));
}

function setEmotion(emotion) {
    currentEmotion = emotion;
    targetEmotionValues = {};
    // Update blink schedule context-sensitively
    scheduleNextBlink();

    // Determine morphs to use for this emotion
    let targets = [];
    if (emotion === 'neutral') {
        targets = []; // all emotion morphs go to 0
    } else {
        targets = findEmotionMorphs(emotion);
        // Fallbacks by exact names often used in VRoid exports
        if (targets.length === 0) {
            const fallbackMap = {
                smile: ['Fcl_FCL_Smile', 'Fcl_FCL_Smile_L', 'Fcl_FCL_Smile_R', 'Fcl_CHEEK_Rise'],
                angry: ['Fcl_BRW_Angry', 'Fcl_BRW_Angry_L', 'Fcl_BRW_Angry_R'],
                sad: ['Fcl_BRW_Sad', 'Fcl_BRW_Sad_L', 'Fcl_BRW_Sad_R']
            };
            (fallbackMap[emotion] || []).forEach(n => {
                if (availableMorphNames.includes(n)) targets.push(n);
            });
        }

        // When smiling, avoid eye-closing morphs like EYE_Smile / EYE_Close
        if (emotion === 'smile') {
            targets = targets.filter(n => {
                const lower = n.toLowerCase();
                const isEye = lower.includes('eye');
                const isOpen = lower.includes('open') || lower.includes('wide');
                // keep non-eye or explicit open/wide eye morphs only
                return !isEye || isOpen;
            });
        } else if (emotion === 'surprised') {
            // prefer eye wide + brows up; avoid mouth unless specific O shape is available
            targets = targets.filter(n => {
                const l = n.toLowerCase();
                if (l.includes('eye') && (l.includes('wide') || l.includes('open'))) return true;
                if (l.includes('brw') && (l.includes('up') || l.includes('rise') || l.includes('raise') || l.includes('surprise'))) return true;
                // Avoid closing eyes or sad/angry brow shapes
                if (l.includes('close') || l.includes('sad') || l.includes('angry')) return false;
                // allow classic "O" mouth if exists
                if (l.includes('mth') && (l.includes('o') || l.includes('oh'))) return true;
                return false;
            });
        }
    }

    // Set desired target values
    // Keep mouth shapes for lip sync separate; we won't touch Fcl_MTH_* here
    const mouthPrefix = 'fcl_mth_';
    const isMouth = (name) => name.toLowerCase().startsWith(mouthPrefix);

    // First zero-out previous emotion morphs (excluding mouth)
    allEmotionMorphNames.forEach(n => {
        if (!isMouth(n)) targetEmotionValues[n] = 0;
    });

    // Now set current emotion morphs with careful tuning
    if (emotion === 'smile') {
        // Prefer mouth-only smile morphs; limit cheek and composite smiles to avoid eye squint
        const lowerAll = availableMorphNames.map(n => ({n, l: n.toLowerCase()}));
        const mouthSmile = lowerAll.filter(o => o.l.includes('mth') && o.l.includes('smile')).map(o => o.n);
        const cheek = lowerAll.filter(o => o.l.includes('cheek') && (o.l.includes('rise') || o.l.includes('up'))).map(o => o.n);
        const compositeSmile = targets.filter(n => {
            const l = n.toLowerCase();
            if (l.includes('mth')) return false; // handled above
            if (l.includes('eye')) return false; // avoid eye smiles
            if (l.includes('brw')) return false; // avoid heavy brow changes
            if (l.includes('cheek')) return false; // handled separately
            return l.includes('smile');
        });

        // Softer, natural smile: reduce mouth intensity and cheeks
        mouthSmile.forEach(n => { if (!isMouth(n)) return; targetEmotionValues[n] = 0.55; allEmotionMorphNames.add(n); });
        cheek.forEach(n => { targetEmotionValues[n] = 0.08; allEmotionMorphNames.add(n); });
        compositeSmile.forEach(n => { if (!isMouth(n)) { targetEmotionValues[n] = 0.2; allEmotionMorphNames.add(n); } });

        // If we didn't find any mouth-specific smiles, fall back to whatever targets we had but softened
        if (mouthSmile.length === 0 && compositeSmile.length === 0 && targets.length) {
            targets.forEach(n => { if (!isMouth(n)) { targetEmotionValues[n] = 0.4; allEmotionMorphNames.add(n); } });
        }
    } else {
        const intensity = 0.6; // default for other emotions
        targets.forEach(n => {
            if (!isMouth(n)) {
                targetEmotionValues[n] = intensity;
                allEmotionMorphNames.add(n);
            }
        });
    }

    // Extra safeguards for smile: explicitly counter any eye-close morphs
    if (emotion === 'smile') {
        const makeZero = (name) => {
            if (availableMorphNames.includes(name)) {
                targetEmotionValues[name] = 0;
                allEmotionMorphNames.add(name);
            }
        };
        const maybeSet = (name, val) => {
            if (availableMorphNames.includes(name)) {
                targetEmotionValues[name] = val;
                allEmotionMorphNames.add(name);
            }
        };
        // Common eye-close/smile morphs to zero
        ['Fcl_EYE_Close','Fcl_EYE_Close_L','Fcl_EYE_Close_R','Fcl_EYE_Smile','Fcl_EYE_Smile_L','Fcl_EYE_Smile_R'].forEach(makeZero);
        // Slightly open eyes if model supports it
    // Keep eyes close to neutral; avoid wide look
    ['Fcl_EYE_Open'].forEach(n => maybeSet(n, 0.05));

    // Keep brows neutral to slightly raised, avoid sad/angry brow shapes
    ['Fcl_BRW_Sad','Fcl_BRW_Sad_L','Fcl_BRW_Sad_R','Fcl_BRW_Angry','Fcl_BRW_Angry_L','Fcl_BRW_Angry_R'].forEach(makeZero);
    const browUpCandidates = ['Fcl_BRW_Rise','Fcl_BRW_Raise','Fcl_BRW_Up'];
    browUpCandidates.forEach(n => maybeSet(n, 0.04));
    }

    // Body-language tweaks (subtle) based on emotion
    applyBodyLanguage(emotion);
}

function updateEmotionBlends(deltaTime) {
    // Smoothly lerp activeEmotionValues toward targetEmotionValues, apply via setMorphTarget
    const names = new Set([...Object.keys(activeEmotionValues), ...Object.keys(targetEmotionValues)]);
    const t = Math.min(1, EMOTION_LERP_SPEED * deltaTime);
    names.forEach(n => {
        const cur = activeEmotionValues[n] ?? 0;
        const tar = targetEmotionValues[n] ?? 0;
        const nxt = cur + (tar - cur) * t;
        activeEmotionValues[n] = nxt;
        setMorphTarget(n, nxt);
    });
}

// Subtle body language modulation by emotion
function applyBodyLanguage(emotion) {
    if (!model) return;
    model.traverse((child) => {
        if (!(child.isBone || child.type === 'Bone')) return;
        const name = child.name.toLowerCase();
        if (name.includes('shoulder') || name.includes('upperarm')) {
            // baseline
            const baseZ = name.includes('left') || name.includes('l_') ? Math.PI * 0.03 : -Math.PI * 0.03;
            child.rotation.z = baseZ;
            if (emotion === 'sad') {
                child.rotation.x = -0.12; // a bit slumped forward
            } else if (emotion === 'angry') {
                child.rotation.x = 0.08; // tensed up
            } else {
                child.rotation.x = -0.05; // neutral baseline
            }
        }
        if (name.includes('spine') || name.includes('chest') || name.includes('upperchest')) {
            if (emotion === 'sad') {
                child.rotation.x = -0.04;
            } else if (emotion === 'angry') {
                child.rotation.x = 0.03;
            } else {
                child.rotation.x = 0;
            }
        }
        if (name.includes('head')) {
            if (emotion === 'sad') {
                child.rotation.x += 0.04; // slight down tilt
            } else if (emotion === 'angry') {
                child.rotation.x += -0.02; // slight up/forward
            }
        }
    });
}

function resetMouthShape() {
    if (faceMeshes.length === 0) return;
    
    // Reset all mouth blend shapes to 0 (neutral position)
    const mouthShapes = ['Fcl_MTH_A', 'Fcl_MTH_I', 'Fcl_MTH_U', 'Fcl_MTH_E', 'Fcl_MTH_O'];
    mouthShapes.forEach(shape => setMorphTarget(shape, 0));
    
    console.log('Mouth reset to neutral position');
}

function setBlinkValue(value) {
    // Try different blink morph target names from your model
    const blinkTargets = ['Fcl_EYE_Close', 'Fcl_EYE_Close_L', 'Fcl_EYE_Close_R'];
    // When smiling, slightly reduce blink amplitude (but not too much)
    const blinkScale = currentEmotion === 'smile' ? 0.6 : 1.0;
    const v = Math.max(0, Math.min(1, value * blinkScale));
    blinkTargets.forEach(target => {
        setMorphTarget(target, v);
    });
}

// ========== EMOTION CLASSIFIER (heuristic) ==========
function classifyEmotion(text) {
    const t = (text || '').toLowerCase();
    if (!t) return 'neutral';

    // Basic lists and phrases
    const neg = ['not', "isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't", 'no', "can't", "couldn't", "won't"];
    const ampWords = ['very','so','extremely','too','really','super','quite','incredibly','highly','terribly','awfully'];

    const dict = {
        smile: ['happy','joy','joyful','glad','smile','smiling','grin','excited','delighted','awesome','amazing','great','wonderful','love','loved','lovely','proud','celebrate','passed','win','won','promotion','congrats','congratulations','success','successful','fortunate','ace','aced'],
        angry: ['angry','mad','furious','rage','annoyed','irritated','pissed','hate','hated','upset','frustrated','disgusted','annoying','unfair','cheated','scam','stupid','idiot','lied','lie','betray','betrayed','ridiculous','terrible','trash','garbage'],
        sad: ['sad','cry','crying','unhappy','down','depressed','heartbroken','lonely','alone','miss','missing','broke','broken','tears','tearful','miserable','sorrow','grief','tragic','pain','hurts','hurt','disappointed','disappointment','failure','failed','lose','lost','regret','ashamed','low','poor','bad'],
        surprised: ['surprised','astonished','shocked','whoa','wow','no way','unbelievable','really?']
    };

    const sadPhrases = [
        'my dog died','my dog dies','my dog passed','my dog is dead','my pet died','passed away','i lost my','she died','he died','is no longer with us','funeral','rest in peace',
        'poor marks','low marks','bad marks','poor grades','low grades','bad grades','failed exam','failed the exam','failed my exam','failed in exam','failed test','i failed','i did not pass','i didn\'t pass','didn\'t pass','flunked','backlog','supplementary','scored poorly','scored very low','marks are low','very poor marks','got very poor marks','my results were bad','i messed up my exam'
    ];
    const angryPhrases = ['this is unfair','i was cheated','they cheated me','got scammed','i am furious','makes me so mad','waste of time','terrible service','so annoying'];
    const smilePhrases = ['i passed with flying colors','i got good marks','i scored high','i aced the exam','i got promoted','best day ever','i am so happy'];

    let scores = { smile: 0, angry: 0, sad: 0, surprised: 0 };

    // Phrase boosts
    sadPhrases.forEach(p => { if (t.includes(p)) scores.sad += 4; });
    angryPhrases.forEach(p => { if (t.includes(p)) scores.angry += 4; });
    smilePhrases.forEach(p => { if (t.includes(p)) scores.smile += 4; });

    // Token scoring
    const tokens = t.replace(/[^a-z0-9\s']/g,' ').split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i++) {
        const w = tokens[i];
        const prev = tokens[i-1] || '';
        const prev2 = tokens[i-2] || '';
        const isNeg = neg.includes(prev) || neg.includes(prev2);
        const amp = 1 + (ampWords.includes(prev) || ampWords.includes(prev2) ? 0.7 : 0);
        const add = (emo, base) => { scores[emo] += (isNeg ? -base * 0.7 : base) * amp; };

        if (dict.smile.includes(w)) add('smile', 1);
        if (dict.angry.includes(w)) add('angry', 1);
        if (dict.sad.includes(w)) add('sad', 1.2);

        if (/^die|died|dies|dead|death$/.test(w)) add('sad', 2.5);
        if (/^kill|killing|killed$/.test(w)) add('angry', 1.5);
        if (/^fail|failed|failing|failure$/.test(w)) add('sad', 2.0);
        if (/^poor|bad|low$/.test(w) && (tokens.includes('marks') || tokens.includes('grade') || tokens.includes('grades') || tokens.includes('exam') || tokens.includes('exams') || tokens.includes('score') || tokens.includes('scores') || tokens.includes('result') || tokens.includes('results'))) add('sad', 2.2);
        if (/^proud$/.test(w)) add('smile', 1.8);
    }

    // Punctuation emphasis
    const bangs = (t.match(/!/g) || []).length;
    scores.smile += bangs * 0.2;
    scores.angry += bangs * 0.3;

    const entries = Object.entries(scores).sort((a,b)=>b[1]-a[1]);
    const [topLabel, topScore] = entries[0];
    if (topScore <= 0.5) {
        if ((t.includes('marks') || t.includes('grades') || t.includes('exam') || t.includes('test') || t.includes('score') || t.includes('results')) && (t.includes('poor') || t.includes('low') || t.includes('bad') || t.includes('failed'))) {
            return 'sad';
        }
        return 'neutral';
    }
    return topLabel;
}

// ========== TSUNDERE LILLY EMOTION HANDLING ==========
async function classifyOutgoingEmotion(text, userInput = '') {
    // Handle text or object response formats
    if (typeof text === 'object' && text !== null && text.text && text.emotion) {
        console.log('Using predetermined tsundere emotion:', text.emotion);
        // Return the emotion that was predetermined with the response
        return text.emotion;
    }
    
    console.log('Analyzing tsundere response emotion:', text);
    // Default tsundere mood is angry
    return 'angry';
}

// Check if this is just asking about emotions rather than expressing them
function checkIsQuestionAboutEmotion(userInput, modelResponse) {
    // Normalize inputs
    const userText = (userInput || '').toLowerCase();
    const responseText = (modelResponse || '').toLowerCase();
    
    // Check for patterns of asking about emotions
    const askPatterns = [
        /are you (?:feeling |being )?(sad|happy|angry|upset|mad)/i,
        /do you feel (sad|happy|angry|upset|mad)/i,
        /why (?:are|do) you (?:look|seem|sound) (sad|happy|angry|upset|mad)/i,
        /^are you (sad|happy|angry|upset|mad)/i
    ];
    
    // If user asked about emotions, check if model is just responding to the question
    for (const pattern of askPatterns) {
        if (pattern.test(userText)) {
            // This was a question about emotions, so model should stay neutral
            return true;
        }
    }
    
    return false;
}

// Enhanced emotion detection specifically for model responses
function analyzeResponseEmotion(text) {
    if (!text) return 'neutral';
    const t = text.toLowerCase();
    
    // Classify without using question-focused features from classifyEmotion()
    const patterns = {
        smile: [
            /(that's|thats) (great|amazing|awesome|wonderful)/i,
            /(i'?m |im |i am )(happy|glad|excited|thrilled)/i,
            /congratulations|congrats|well done|good job|excellent work/i,
            /(sounds|that is|that's) (fantastic|excellent|wonderful)/i,
            /😊|😃|😄|😁|🙂|👍/
        ],
        sad: [
            /(i'?m |im |i am )(sorry|sad) (to hear|about|that)/i,
            /(that's|thats) (unfortunate|sad|disappointing)/i,
            /i understand (your|this) (pain|sadness|frustration)/i,
            /😔|😢|😭|😥|💔/
        ],
        angry: [
            /(that's|thats) (frustrating|annoying|unfair)/i,
            /shouldn'?t (have|be) (treated|handled|dealt)/i,
            /(i'?m |im |i am )(upset|angry|frustrated) (about|that|with)/i,
            /😠|😡|👿|💢/
        ],
        surprised: [
            /(wow|whoa|oh my|oh\!|really\?|seriously\?)/i,
            /that'?s (surprising|unexpected|hard to believe)/i,
            /(i'?m |im |i am )(surprised|shocked|astonished)/i,
            /(didn'?t|did not) (expect|anticipate|think)/i,
            /😲|😮|😯|😱|😵/
        ]
    };
    
    // Check for pattern matches
    for (const [emotion, emotionPatterns] of Object.entries(patterns)) {
        for (const pattern of emotionPatterns) {
            if (pattern.test(t)) {
                return emotion === 'smile' ? 'smile' : emotion;
            }
        }
    }
    
    // Fall back to the general classifier as a secondary check
    return classifyEmotion(text);
}

// ========== INITIALIZE IDLE POSE ==========
function initializeIdlePose() {
    if (!model) return;
    
    console.log('Initializing idle pose to prevent T-pose...');
    
    // Store original bone transforms and set natural pose
    model.traverse((child) => {
        if (child.isBone || child.type === 'Bone') {
            const name = child.name.toLowerCase();
            
            // Store original transforms
            if (!child.userData.originalPosition) {
                child.userData.originalPosition = child.position.clone();
            }
            if (!child.userData.originalRotation) {
                child.userData.originalRotation = child.rotation.clone();
            }
            if (!child.userData.originalScale) {
                child.userData.originalScale = child.scale.clone();
            }
            
            // Ensure scale is normal (prevent stretching)
            child.scale.set(1, 1, 1);
            
            // Set natural arm positions (less T-pose)
            if (name.includes('upperarm') || name.includes('shoulder')) {
                if (name.includes('left') || name.includes('l_')) {
                    child.rotation.z = Math.PI * 0.03; // Very slight downward angle
                    child.rotation.x = -0.05; // Slight forward
                } else if (name.includes('right') || name.includes('r_')) {
                    child.rotation.z = -Math.PI * 0.03; // Very slight downward angle
                    child.rotation.x = -0.05; // Slight forward
                }
            }
            
            // Keep spine straight and prevent stretching
            if (name.includes('spine') || name.includes('back')) {
                child.rotation.x = 0;
                child.rotation.z = 0;
                child.position.copy(child.userData.originalPosition);
            }
            
            // Set head to neutral
            if (name.includes('head')) {
                child.rotation.set(0, 0, 0);
            }
            
            // Ensure lower arms hang naturally
            if (name.includes('lowerarm') || name.includes('forearm')) {
                child.rotation.x = 0.1; // Slight bend
            }
        }
    });
    
    console.log('Idle pose initialized - T-pose reduced, stretching prevented');
}

// ========== FIND HEAD BONE & CAMERA FOCUS HELPERS ==========
function findHeadBone() {
    if (!model) return null;
    let headBone = null;
    model.traverse((child) => {
        if (child.isBone || child.type === 'Bone') {
            const n = child.name.toLowerCase();
            if (n.includes('head') || n.includes('neck') || n.includes('j_bip_c_head')) {
                headBone = child;
            }
        }
    });
    if (headBone) {
        // compute world position target
        headTarget = new THREE.Vector3();
        headBone.getWorldPosition(headTarget);
        console.log('Head bone found:', headBone.name, 'worldPos:', headTarget);
    } else {
        console.warn('No head bone found - camera focus will use default target');
    }
    return headBone;
}

function focusOnHead(distance = 0.6) {
    if (!model) return;
    cameraFocusDistance = Math.max(0.2, distance);
    if (!headTarget) findHeadBone();
    if (headTarget) {
        const offset = new THREE.Vector3(0, 0.12, cameraFocusDistance);
        const newPos = new THREE.Vector3().copy(headTarget).add(offset);
        camera.position.copy(newPos);
    camera.lookAt(headTarget.x, headTarget.y + HEAD_LOOKAT_OFFSET_Y, headTarget.z);
        console.log('Camera focused on head at distance', cameraFocusDistance);
    } else {
        console.log('Head target not found; cannot focus camera on head');
    }
}

// ========== ENHANCED IDLE ANIMATIONS ==========
function updateIdleAnimations(deltaTime) {
    if (!model) return;
    
    idleTime += deltaTime;
    
    // ========== SUBTLE BREATHING ANIMATION ==========
    breathingPhase += deltaTime * 1.2; // Breathing speed
    const breathingIntensity = Math.sin(breathingPhase) * 0.003; // Much more subtle movement
    
    // Find and animate breathing bones with much less intensity
    model.traverse((child) => {
        if (child.isBone || child.type === 'Bone') {
            const name = child.name.toLowerCase();
            
            // Only apply very subtle breathing to chest, avoid spine stretching
            if (name.includes('chest') || name.includes('upperchest')) {
                // Store original position if not stored
                if (!child.userData.originalPosition) {
                    child.userData.originalPosition = child.position.clone();
                }
                
                // Apply very subtle breathing movement
                child.position.y = child.userData.originalPosition.y + breathingIntensity * 0.1;
                child.rotation.x = breathingIntensity * 0.05; // Very subtle rotation
            }
        }
    });
    
    // ========== HEAD SWAY ANIMATION ==========
    headSwayPhase += deltaTime * 0.3; // Slow head sway
    const headSway = Math.sin(headSwayPhase) * 0.01; // Very subtle sway
    
    model.traverse((child) => {
        if (child.isBone || child.type === 'Bone') {
            const name = child.name.toLowerCase();
            
            if (name.includes('head')) { // Track head always (also during speech)
                // Store original rotation if not stored
                if (!child.userData.originalRotation) {
                    child.userData.originalRotation = child.rotation.clone();
                }
                
                // Combine mouse tracking with subtle idle sway
                const speakingDampen = isPlaying ? 0.6 : 1.0; // slightly reduced while speaking
                const idleSwayY = headSway * 0.3 * speakingDampen;
                const idleSwayX = Math.sin(headSwayPhase * 0.7) * 0.005 * speakingDampen;
                
                child.rotation.y = THREE.MathUtils.lerp(
                    child.rotation.y, 
                    (targetHeadRotationY * speakingDampen) + idleSwayY, 
                    1 - Math.pow(0.02, deltaTime)
                );
                child.rotation.x = THREE.MathUtils.lerp(
                    child.rotation.x, 
                    (targetHeadRotationX * speakingDampen) + idleSwayX, 
                    1 - Math.pow(0.02, deltaTime)
                );
            }
        }
    });
    
    // ========== BLINKING ANIMATION ==========
    blinkTimer += deltaTime;
    
    if (blinkTimer >= nextBlinkTime) {
        // Start blink
        const blinkDuration = 0.15; // Quick but natural blink
        const blinkProgress = Math.min((blinkTimer - nextBlinkTime) / blinkDuration, 1);
        
        if (blinkProgress < 0.5) {
            // Closing eyes (faster)
            setBlinkValue(blinkProgress * 2);
        } else {
            // Opening eyes (slower)
            setBlinkValue(2 - blinkProgress * 2);
        }
        
        if (blinkProgress >= 1) {
            // Blink complete, schedule next blink
            blinkTimer = 0;
            scheduleNextBlink();
            setBlinkValue(0);
        }
    }
}

// ========== MAIN ANIMATION LOOP ==========
function animate() {
    requestAnimationFrame(animate);
    
    const deltaTime = clock.getDelta();
    
    // Update model animations
    if (model) {
        updateIdleAnimations(deltaTime);
    updateEmotionBlends(deltaTime);
    }
    
    // Update animation mixer for any loaded animations
    if (mixer) {
        mixer.update(deltaTime);
    }
    
    if (renderer && scene && camera) {
        renderer.render(scene, camera);
    }
}
