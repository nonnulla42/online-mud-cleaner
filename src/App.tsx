/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Upload, Play, Square, Activity, Sliders, Volume2, Headphones, Info, Download } from 'lucide-react';

type PlaybackMode = 'none' | 'original' | 'cleaned';

// Helper to convert AudioBuffer to WAV format
function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const format = 1; // PCM
  const bitDepth = 16;

  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;

  const data = new DataView(new ArrayBuffer(44 + buffer.length * blockAlign));

  const writeString = (offset: number, string: string) => {
    for (let i = 0; i < string.length; i++) {
      data.setUint8(offset + i, string.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  data.setUint32(4, 36 + buffer.length * blockAlign, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, format, true);
  data.setUint16(22, numChannels, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * blockAlign, true);
  data.setUint16(32, blockAlign, true);
  data.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  data.setUint32(40, buffer.length * blockAlign, true);

  let offset = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let channel = 0; channel < numChannels; channel++) {
      const sample = Math.max(-1, Math.min(1, buffer.getChannelData(channel)[i]));
      data.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
      offset += 2;
    }
  }

  return new Blob([data], { type: 'audio/wav' });
}

export default function App() {
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('none');
  const [mudReduction, setMudReduction] = useState<number>(-4);
  const [centerFreq, setCenterFreq] = useState<number>(350);
  const [outputGain, setOutputGain] = useState<number>(2);
  const [status, setStatus] = useState<string>('Ready to load audio');
  const [error, setError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const filterNodeRef = useRef<BiquadFilterNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const startTimeRef = useRef<number>(0);
  const offsetRef = useRef<number>(0);
  const requestRef = useRef<number | null>(null);

  // Initialize AudioContext on first interaction
  const initAudioCtx = () => {
    if (!audioCtxRef.current) {
      audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume();
    }
  };

  const updateProgress = useCallback(() => {
    if (playbackMode !== 'none' && audioCtxRef.current) {
      const elapsed = audioCtxRef.current.currentTime - startTimeRef.current;
      const current = offsetRef.current + elapsed;
      
      if (current >= duration) {
        setCurrentTime(duration);
        setPlaybackMode('none');
        if (requestRef.current) cancelAnimationFrame(requestRef.current);
      } else {
        setCurrentTime(current);
        requestRef.current = requestAnimationFrame(updateProgress);
      }
    }
  }, [playbackMode, duration]);

  useEffect(() => {
    if (playbackMode !== 'none') {
      requestRef.current = requestAnimationFrame(updateProgress);
    } else if (requestRef.current) {
      cancelAnimationFrame(requestRef.current);
    }
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, [playbackMode, updateProgress]);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!['audio/wav', 'audio/mpeg', 'audio/mp3', 'audio/x-wav'].includes(file.type) && !file.name.endsWith('.wav') && !file.name.endsWith('.mp3')) {
      setError('Unsupported file format. Please upload a WAV or MP3 file.');
      return;
    }

    setError(null);
    setStatus('Decoding audio...');
    setFileName(file.name);
    
    try {
      initAudioCtx();
      const arrayBuffer = await file.arrayBuffer();
      const decodedBuffer = await audioCtxRef.current!.decodeAudioData(arrayBuffer);
      setAudioBuffer(decodedBuffer);
      setDuration(decodedBuffer.duration);
      setCurrentTime(0);
      offsetRef.current = 0;
      setStatus('File loaded: ' + file.name);
    } catch (err) {
      console.error(err);
      setError('Failed to decode audio file.');
      setStatus('Error loading file');
    }
  };

  const stopPlayback = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.stop();
      } catch (e) {
        // Source might already be stopped
      }
      sourceNodeRef.current = null;
    }
    setPlaybackMode('none');
    setStatus(audioBuffer ? 'File loaded' : 'Ready to load audio');
  }, [audioBuffer]);

  const startPlayback = (mode: PlaybackMode, seekOffset?: number) => {
    if (!audioBuffer || !audioCtxRef.current) return;

    stopPlayback();
    initAudioCtx();

    const startOffset = seekOffset !== undefined ? seekOffset : (mode === playbackMode ? offsetRef.current : 0);
    offsetRef.current = startOffset;
    startTimeRef.current = audioCtxRef.current.currentTime;

    const source = audioCtxRef.current.createBufferSource();
    source.buffer = audioBuffer;
    
    if (mode === 'original') {
      source.connect(audioCtxRef.current.destination);
      setStatus('Playing original');
    } else if (mode === 'cleaned') {
      const filter = audioCtxRef.current.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = centerFreq;
      filter.gain.value = mudReduction;
      filter.Q.value = 1.0;
      
      const gainNode = audioCtxRef.current.createGain();
      gainNode.gain.value = Math.pow(10, outputGain / 20);
      
      source.connect(filter);
      filter.connect(gainNode);
      gainNode.connect(audioCtxRef.current.destination);
      
      filterNodeRef.current = filter;
      gainNodeRef.current = gainNode;
      setStatus('Playing cleaned');
    }

    source.start(0, startOffset);
    sourceNodeRef.current = source;
    setPlaybackMode(mode);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newOffset = parseFloat(e.target.value);
    setCurrentTime(newOffset);
    if (playbackMode !== 'none') {
      startPlayback(playbackMode, newOffset);
    } else {
      offsetRef.current = newOffset;
    }
  };

  const handleDownload = async () => {
    if (!audioBuffer) return;
    
    setIsDownloading(true);
    setStatus('Processing export...');
    
    try {
      // Create OfflineAudioContext to render the processed audio at high speed
      const offlineCtx = new OfflineAudioContext(
        audioBuffer.numberOfChannels,
        audioBuffer.length,
        audioBuffer.sampleRate
      );
      
      const source = offlineCtx.createBufferSource();
      source.buffer = audioBuffer;
      
      const filter = offlineCtx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = centerFreq;
      filter.gain.value = mudReduction;
      filter.Q.value = 1.0;
      
      const gainNode = offlineCtx.createGain();
      gainNode.gain.value = Math.pow(10, outputGain / 20);
      
      source.connect(filter);
      filter.connect(gainNode);
      gainNode.connect(offlineCtx.destination);
      
      source.start(0);
      
      const renderedBuffer = await offlineCtx.startRendering();
      const wavBlob = audioBufferToWav(renderedBuffer);
      
      const url = URL.createObjectURL(wavBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'cleaned-audio.wav';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      
      setStatus('Download complete');
    } catch (err) {
      console.error(err);
      setError('Failed to export audio.');
      setStatus('Export failed');
    } finally {
      setIsDownloading(false);
    }
  };

  const formatTime = (time: number) => {
    const mins = Math.floor(time / 60);
    const secs = Math.floor(time % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // Update filter and gain parameters in real-time
  useEffect(() => {
    if (audioCtxRef.current && playbackMode === 'cleaned') {
      if (filterNodeRef.current) {
        filterNodeRef.current.frequency.setTargetAtTime(centerFreq, audioCtxRef.current.currentTime, 0.05);
        filterNodeRef.current.gain.setTargetAtTime(mudReduction, audioCtxRef.current.currentTime, 0.05);
      }
      if (gainNodeRef.current) {
        const linearGain = Math.pow(10, outputGain / 20);
        gainNodeRef.current.gain.setTargetAtTime(linearGain, audioCtxRef.current.currentTime, 0.05);
      }
    }
  }, [centerFreq, mudReduction, outputGain, playbackMode]);

  return (
    <div className="min-h-screen bg-[#0A0A0B] text-[#E1E1E6] font-sans flex flex-col items-center py-12 px-4 overflow-x-hidden">
      {/* Main Tool Card */}
      <div className="w-full max-w-md bg-[#151619] rounded-2xl border border-[#2A2B2F] shadow-2xl overflow-hidden mb-16">
        {/* Header */}
        <div className="p-6 border-bottom border-[#2A2B2F] bg-[#1C1D21]">
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2 bg-[#F27D26]/10 rounded-lg">
              <Activity className="w-6 h-6 text-[#F27D26]" />
            </div>
            <h1 className="text-xl font-bold tracking-tight uppercase">Mud Cleaner Demo</h1>
          </div>
          <p className="text-sm text-[#8E9299] leading-relaxed">
            Upload a track and hear the difference after reducing muddy frequencies (200–500 Hz).
          </p>
        </div>

        {/* Main Interface */}
        <div className="p-8 space-y-6">
          {/* File Upload */}
          <div className="relative group">
            <input
              type="file"
              accept=".wav,.mp3"
              onChange={handleFileUpload}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
            />
            <div className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-[#2A2B2F] rounded-xl group-hover:border-[#F27D26] transition-colors bg-[#1C1D21]/50">
              <Upload className="w-8 h-8 text-[#8E9299] mb-3 group-hover:text-[#F27D26] transition-colors" />
              <span className="text-sm font-medium text-[#8E9299] group-hover:text-[#E1E1E6] truncate max-w-full px-4">
                {fileName || 'Drop WAV or MP3 here'}
              </span>
            </div>
          </div>

          {/* Seek Bar */}
          <div className="space-y-2">
            <div className="flex justify-between text-[10px] font-mono text-[#8E9299] uppercase tracking-wider">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(duration)}</span>
            </div>
            <input
              type="range"
              min="0"
              max={duration || 0}
              step="0.01"
              value={currentTime}
              onChange={handleSeek}
              disabled={!audioBuffer}
              className="w-full h-1.5 bg-[#1C1D21] rounded-lg appearance-none cursor-pointer accent-[#F27D26] disabled:opacity-30"
            />
          </div>

          {/* Controls */}
          <div className="grid grid-cols-2 gap-4">
            <button
              onClick={() => startPlayback('original')}
              disabled={!audioBuffer}
              className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl font-bold text-sm transition-all ${
                playbackMode === 'original'
                  ? 'bg-[#E1E1E6] text-[#0A0A0B]'
                  : 'bg-[#1C1D21] text-[#8E9299] hover:bg-[#2A2B2F] disabled:opacity-30 disabled:cursor-not-allowed'
              }`}
            >
              <Volume2 className="w-4 h-4" />
              ORIGINAL
            </button>
            <button
              onClick={() => startPlayback('cleaned')}
              disabled={!audioBuffer}
              className={`flex items-center justify-center gap-2 py-3 px-4 rounded-xl font-bold text-sm transition-all ${
                playbackMode === 'cleaned'
                  ? 'bg-[#F27D26] text-white'
                  : 'bg-[#1C1D21] text-[#8E9299] hover:bg-[#2A2B2F] disabled:opacity-30 disabled:cursor-not-allowed'
              }`}
            >
              <Headphones className="w-4 h-4" />
              CLEANED
            </button>
          </div>

          {playbackMode !== 'none' && (
            <button
              onClick={stopPlayback}
              className="w-full flex items-center justify-center gap-2 py-3 bg-[#FF4444]/10 text-[#FF4444] rounded-xl font-bold text-sm hover:bg-[#FF4444]/20 transition-all border border-[#FF4444]/20"
            >
              <Square className="w-4 h-4 fill-current" />
              STOP PLAYBACK
            </button>
          )}

          <button
            onClick={handleDownload}
            disabled={!audioBuffer || isDownloading}
            className="w-full flex items-center justify-center gap-2 py-4 bg-[#F27D26] text-white rounded-xl font-bold text-sm hover:bg-[#D96A1D] transition-all shadow-lg shadow-[#F27D26]/20 disabled:opacity-30 disabled:cursor-not-allowed disabled:shadow-none"
          >
            {isDownloading ? (
              <Activity className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            {isDownloading ? 'PROCESSING...' : 'DOWNLOAD CLEANED AUDIO'}
          </button>

          {/* Sliders */}
          <div className="space-y-6 pt-4 border-t border-[#2A2B2F]">
            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <label className="text-[10px] font-mono uppercase tracking-widest text-[#8E9299]">Mud Reduction</label>
                <span className="text-xs font-mono text-[#F27D26]">{mudReduction} dB</span>
              </div>
              <input
                type="range"
                min="-8"
                max="0"
                step="0.5"
                value={mudReduction}
                onChange={(e) => setMudReduction(parseFloat(e.target.value))}
                className="w-full h-1.5 bg-[#1C1D21] rounded-lg appearance-none cursor-pointer accent-[#F27D26]"
              />
            </div>

            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <label className="text-[10px] font-mono uppercase tracking-widest text-[#8E9299]">Center Frequency</label>
                <span className="text-xs font-mono text-[#F27D26]">{centerFreq} Hz</span>
              </div>
              <input
                type="range"
                min="200"
                max="500"
                step="1"
                value={centerFreq}
                onChange={(e) => setCenterFreq(parseInt(e.target.value))}
                className="w-full h-1.5 bg-[#1C1D21] rounded-lg appearance-none cursor-pointer accent-[#F27D26]"
              />
            </div>

            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <label className="text-[10px] font-mono uppercase tracking-widest text-[#8E9299]">Output Gain</label>
                <span className="text-xs font-mono text-[#F27D26]">{outputGain > 0 ? '+' : ''}{outputGain} dB</span>
              </div>
              <input
                type="range"
                min="-6"
                max="6"
                step="0.5"
                value={outputGain}
                onChange={(e) => setOutputGain(parseFloat(e.target.value))}
                className="w-full h-1.5 bg-[#1C1D21] rounded-lg appearance-none cursor-pointer accent-[#F27D26]"
              />
            </div>
          </div>
        </div>

        {/* Status Bar */}
        <div className="px-6 py-3 bg-[#0A0A0B] border-t border-[#2A2B2F] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className={`w-2 h-2 rounded-full ${playbackMode !== 'none' ? 'bg-[#00FF00] animate-pulse shadow-[0_0_8px_rgba(0,255,0,0.5)]' : 'bg-[#2A2B2F]'}`} />
            <span className="text-[10px] font-mono uppercase tracking-wider text-[#8E9299] truncate max-w-[200px]">
              {status}
            </span>
          </div>
          {error && (
            <span className="text-[10px] font-mono uppercase tracking-wider text-[#FF4444]">
              ERROR
            </span>
          )}
        </div>
      </div>

      {/* SEO Section */}
      <div className="w-full max-w-[700px] space-y-12 mt-16">
        <section className="space-y-4">
          <h2 className="text-xl font-bold tracking-tight uppercase text-[#E1E1E6] border-b border-[#2A2B2F]/50 pb-2">
            What is muddy sound in audio?
          </h2>
          <p className="text-base text-[#8E9299]/80 leading-relaxed">
            Muddy sound happens when too many frequencies build up between 200 Hz and 500 Hz.
            This frequency range can make a mix sound unclear, boomy or distant.
            Reducing muddiness helps improve clarity, separation and definition in music production.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-xl font-bold tracking-tight uppercase text-[#E1E1E6] border-b border-[#2A2B2F]/50 pb-2">
            How this mud cleaner works
          </h2>
          <p className="text-base text-[#8E9299]/80 leading-relaxed">
            This free online audio tool allows you to upload a WAV or MP3 file and instantly reduce muddy frequencies.
            You can adjust the reduction amount, choose the center frequency and compare the original and processed sound.
            It is useful for vocals, guitars, drums and full mixes.
          </p>
        </section>

        <section className="space-y-4">
          <h2 className="text-xl font-bold tracking-tight uppercase text-[#E1E1E6] border-b border-[#2A2B2F]/50 pb-2">
            Why removing muddy frequencies is important
          </h2>
          <p className="text-base text-[#8E9299]/80 leading-relaxed">
            Cleaning low-mid buildup helps mixes translate better on speakers and headphones.
            Producers and mixing engineers often use EQ cuts around 250–400 Hz to create space and improve balance.
            This tool makes the process fast and accessible directly in your browser.
          </p>
        </section>
      </div>

      {/* Footer Spacing */}
      <div className="h-12" />

      {/* Error Toast */}
      {error && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 bg-[#FF4444] text-white px-6 py-3 rounded-full shadow-2xl flex items-center gap-3 animate-bounce">
          <Info className="w-4 h-4" />
          <span className="text-sm font-bold">{error}</span>
        </div>
      )}
    </div>
  );
}
