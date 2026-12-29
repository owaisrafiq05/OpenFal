import { openModel } from '../gallery.js'
import { take, readResult, handOff } from './bridge.js'
import { speechEngine } from './speech.js'
import { recordingText, speechInput } from './speech-input.js'
import { projectShelf } from './projects.js'
import { transcript } from './transcribe.js'
import { mediaRequest } from './provider.js'
import { download } from '../console/store.js'
import './media.css'
export function mountMedia(host, route, id, runner, overrides = {}) {
  const lang = id === 'british' ? 'british' : 'american'
  const input = take(id ? route + '/' + id : route)
  const tts = route === 'speech',
    mesh = route === 'mesh',
    splats = mesh && id === 'splats'
  const model = tts ? 'fal-ai/kokoro/' + lang + '-english' : mesh ? 'fal-ai/trellis' : 'fal-ai/wizper'
  const modelLink = '#detail/' + encodeURIComponent(model)
  const engine = overrides.speech || speechEngine()
  if (engine.contract !== 1 || !engine.version) throw Error('Incompatible speech engine')
  let disposeMesh,
    job,
    asset,
    getSelection,
    args,
    newProject,
    closed = false
  const { title, intro, desc } = {
    speech: {
      title: 'Read aloud with Kokoro',
      intro: 'Type a short script and turn it into a voice recording.',
      desc: 'Run Kokoro on your device. Choose a voice, set its speed and download a WAV. The first run checks for a local copy or downloads the voice and language files.',
    },
    audio: {
      title: 'Audio | Waveform editor',
      intro: 'Trim a recording, adjust the volume and save the part you want.',
      desc: 'Open a recording or a hosted result, drag the selection handles and save the chosen audio as a WAV.',
    },
    mesh: {
      title: '3D models | Inspect and export',
      intro: 'Turn a photo into a raised surface or explore a 3D file from every angle.',
      desc: 'Build a single-view relief on this device or generate a complete object with your provider key. Download the model with its camera, or save a picture of the current view.',
    },
    splats: {
      title: '3D captures | Scene editor',
      intro: 'Edit and export a 3D scene captured as Gaussian splats.',
      desc: 'Open a captured scene, select points to move or recolor, and export visible layers. Save a project to keep editing on this device.',
    },
  }[splats ? 'splats' : route]
  host.innerHTML = `<div class="mf"><div class="mf-title"><a href="#models">Models</a><span>/</span><b>${tts ? 'Kokoro' : mesh ? '3D' : 'Audio'}</b><span>/</span>
 ${tts ? '<select aria-label="Accent"><option value="american">american-english</option><option value="british">british-english</option></select>' : '<b>' + (splats ? 'scene editor' : mesh ? 'viewer' : 'editor') + '</b>'}
 <small>On this device</small>${splats ? '' : `<a class="mf-api" href="${modelLink}/api">API ↗</a>`}</div>
 <p class="mf-intro">${intro}</p>
 <nav aria-label="Media playground">
   <a href="${tts && lang === 'british' ? '#speech/british' : '#speech'}" ${tts ? 'aria-current="page"' : ''}>Speech</a>
   <a href="#audio" ${!mesh && !tts ? 'aria-current="page"' : ''}>Audio</a>
   <a href="#mesh" ${mesh && !splats ? 'aria-current="page"' : ''}>3D models</a>
   <a href="#mesh/splats" ${splats ? 'aria-current="page"' : ''}>3D splats</a>
   ${splats ? '' : `<a href="${modelLink}" data-hosted>Hosted Playground ↗</a><a href="${modelLink}/mcp">MCP</a>`}
 </nav>
 <div class="mf-grid"><section class="mf-input"><header><strong>Input</strong><span>On device</span></header>
 <div data-form></div>
 <footer><small data-info></small><div class="mf-bars"><button data-reset>Reset</button><button class="mf-primary" data-run>${tts ? 'Run' : mesh ? 'Open file' : 'Open audio'}</button><button data-stop hidden>Stop</button></div><p role="alert"></p></footer></section>
 <section class="mf-right"><header><strong>Result</strong><button aria-pressed="true" data-preview>Preview</button><button aria-pressed="false" data-json>JSON</button></header>
 <div class="mf-panel"><div data-output></div><pre hidden></pre></div><div class="mf-note" role="status">Ready</div>
 ${splats ? '' : '<p class="mf-key">Hosted runs require your own provider key and may cost money. <a href="#setup/manual">Set up a key</a></p>'}
 <h3>Overview</h3><h2>${title}</h2><p>${desc}</p></section></div></div>`
  const $ = (s) => host.querySelector('.mf ' + s)
  if (!splats) $('.mf-key a').onclick = (event) => {
    if (!runner?.open) return
    event.preventDefault()
    runner.open(true)
    const provider = document.querySelector('#chooseProvider')
    if (provider) provider.open = true
  }
  const controls = $('[data-form]'),
    out = $('[data-output]'),
    run = $('[data-run]'),
    stop = $('[data-stop]')
  const status = (msg) => {
    if (!closed) $('.mf-note').textContent = msg
  }
  const error = (e) => {
    if (!closed) {
      $('[role=alert]').textContent = e.message
      status(e.message)
    }
  }
  const preview = (show) => {
    out.hidden = !show
    $('pre').hidden = show
    $('[data-preview]').setAttribute('aria-pressed', show)
    $('[data-json]').setAttribute('aria-pressed', !show)
  }
  $('[data-preview]').onclick = () => preview(true)
  $('[data-json]').onclick = () => preview(false)
  const describe = (data) => {
    $('pre').textContent = JSON.stringify(data, null, 2)
  }
  const busy = (value) => {
    if (closed) return
    controls.inert = value
    out.inert = value
    run.disabled = $('[data-preview]').disabled = $('[data-json]').disabled = value
    if (splats) $('[data-reset]').inert = value
    else $('[data-reset]').disabled = value
    stop.hidden = !value
  }
  async function action(fn, showPreview = true) {
    if (job || closed) return
    const current = (job = new AbortController())
    $('[role=alert]').textContent = ''
    busy(true)
    if (showPreview) preview(true)
    try {
      await fn(current.signal)
    } catch (e) {
      if (!current.signal.aborted) error(e)
    } finally {
      if (current === job) {
        job = null
        busy(false)
      }
    }
  }
  // Leave the current view alone on save and delete. Only reveal the
  // waveform for measurement while mounting a newly opened project.
  let projectTab
  const projectAction = (fn) => {
    const previous = out.hidden ? 'json' : 'preview'
    return action(async (signal) => {
      projectTab = previous
      try {
        await fn(signal)
      } catch (e) {
        if (e.name === 'QuotaExceededError') throw Error('Free up browser storage and save again. Your open edits are still here.')
        if (e.name === 'SecurityError' || e.name === 'DatabaseClosedError')
          throw Error('Allow site storage in your browser, then reopen this page to use saved projects.')
        throw e
      } finally {
        if (!closed && !signal.aborted) preview(projectTab !== 'json')
      }
    }, false)
  }
  stop.onclick = () => {
    job?.abort()
    job = null
    busy(false)
    status('Stopped.')
  }
  async function showAudio(blob, signal, { saved, params, origin = saved?.origin ?? blob.name } = {}) {
    if (signal.aborted) return
    if (!blob.size || blob.size > 64 * 1024 * 1024) throw Error('Choose a nonempty file up to 64 MiB.')
    const mod = overrides.audio || (await import('./audio.js')).audioEditor
    if (signal.aborted) return
    if (mod.contract !== 1 || !mod.version) throw Error('Incompatible waveform editor')
    const next = new AbortController()
    const stage = document.createElement('div')
    const wasHidden = out.hidden
    signal.addEventListener(
      'abort',
      () => {
        next.abort()
        stage.remove()
        if (!closed && wasHidden) preview(false)
      },
      { once: true },
    )
    preview(true)
    out.append(stage)
    try {
      const selection = await mod.mount(stage, blob, next.signal, {
        saved,
        describe: (details) => {
          if (!next.signal.aborted) describe({ type: blob.type, bytes: blob.size, ...params, ...details })
        },
      })
      if (next.signal.aborted) return
      if (!tts) {
        if (origin) {
          const label = document.createElement('small')
          label.textContent = origin
          stage.prepend(label)
        }
        const saveCaptions = transcript(stage, {
          runner, selection, action, status, draft: saved?.state?.captions, signal: next.signal,
        })
        const snapshot = selection.snapshot
        selection.snapshot = () => {
          const project = snapshot()
          project.origin = origin
          project.state.captions = saveCaptions()
          return project
        }
      }
      asset?.abort()
      asset = next
      out.replaceChildren(stage)
      getSelection = selection
      args = params
      if (!saved && !tts) newProject?.()
      status('Ready · Drag the waveform handles to select a range.')
    } catch (e) {
      next.abort()
      stage.remove()
      throw e
    }
  }
  const loadFile = () => controls.querySelector('[type=file]').click()
  const handoff = () => {
    if (tts) openModel(model, script.read())
    else if (getSelection) {
      let selection
      try {
        selection = getSelection()
      } catch (e) {
        return error(e)
      }
      if (selection.size > 10 * 1024 * 1024)
        return error(Error('The hosted form accepts up to 10 MiB. Select a shorter range.'))
      const reader = new FileReader()
      reader.onerror = () => error(Error('Could not open the selection. Download the WAV and attach it in the Playground.'))
      reader.onload = () => {
        if (!closed) openModel(model, { audio_url: reader.result })
      }
      reader.readAsDataURL(selection)
    } else openModel(model, {})
  }
  if (!mesh) $('[data-hosted]').onclick = (e) => {
    e.preventDefault()
    try {
      handoff()
    } catch (e) {
      error(e)
    }
  }
  let script
  if (tts) {
    script = speechInput({ $, controls, accent: lang, error, action, status })
    $('[data-info]').textContent = 'Kokoro · About 97 MB on first use. Your text stays on this device.'
    const example = () => {
      asset?.abort()
      getSelection = args = null
      out.innerHTML =
        '<audio controls preload="metadata" aria-label="Speech example" src="./examples/openfal-voice.wav"></audio><small>Recorded example · American English · Heart · “' + recordingText + '”</small>'
      describe({ example: true, prompt: recordingText, voice: 'af_heart', speed: 1 })
    }
    async function recording(blob, params, signal, saved) {
      await showAudio(blob, signal, { params, saved })
      if (signal.aborted) return
      const caption = document.createElement('p')
      caption.textContent = 'Recording · ' + params.voice.slice(3) + ' · ' + params.speed + '× · “' + params.prompt + '”'
      const save = document.createElement('button')
      save.textContent = 'Download full speech'
      save.onclick = () => download(blob, 'openfal-speech.wav')
      const edit = document.createElement('button')
      edit.textContent = 'Open selection in Audio'
      edit.onclick = () => {
        try {
          handOff('audio', { blob: getSelection() })
        } catch (e) {
          error(e)
        }
      }
      out.prepend(caption)
      out.append(save, edit)
    }
    newProject = projectShelf(controls, lang + ' speech', {
      action: projectAction,
      status,
      snapshot: () => ({ ...script.snapshot(), tab: projectTab, args, take: getSelection?.snapshot() }),
      restore: async (saved, signal) => {
        if (saved.take) await recording(saved.take.blob, saved.args, signal, saved.take)
        else example()
        if (signal.aborted) return
        script.restore(saved)
        projectTab = saved.tab
      },
    })
    example()
    script.show(input)
    $('[data-reset]').onclick = () => {
      script.reset()
      preview(true)
      status(getSelection ? 'Script reset. Run again to replace the current recording.' : 'Ready')
    }
    run.onclick = () =>
      action(async (signal) => {
        const params = script.read()
        status('Preparing the voice…')
        const blob = await engine.run(params, signal, status)
        if (!signal.aborted) await recording(blob, params, signal)
      })
  } else if (!mesh) {
    controls.innerHTML =
      `<label>Audio file<input type="file" accept="audio/*"></label><p>MP3, WAV, Ogg or another browser-supported recording. Up to 64 MiB, 15 minutes, mono or stereo.</p><button data-example>Open voice sample</button><p><a href="#speech">Generate speech →</a></p>
      <details data-sound><summary>Music and effects</summary>
        <p>Make a new take with your paid provider key. Save current edits first.</p>
        <label>Generate<select data-kind><option value="effect">Sound effect · Stable Audio</option><option value="music">Instrumental · ACE Step</option></select></label>
        <label>Describe the sound<textarea rows="3" data-description placeholder="Wind through dry grass, distant church bell"></textarea></label>
        <label>Duration (seconds)<select data-duration><option>10</option><option>15</option><option>30</option></select></label>
        <div class="mf-bars"><button data-generate>Generate · paid key</button><a href="#jobs">Queue</a></div>
      </details>`
    const sound = $('[data-sound]')
    const kind = $('[data-kind]')
    const description = $('[data-description]')
    const duration = $('[data-duration]')
    kind.onchange = () => {
      description.placeholder = kind.value === 'music' ? 'Jazz, slow tempo, warm bass, brushed drums' : 'Wind through dry grass, distant church bell'
    }
    $('[data-generate]').onclick = () => action(async (signal) => {
      const music = kind.value === 'music'
      const prompt = description.value.trim()
      if (!prompt) throw Error('Describe the sound you want to make.')
      const data = await mediaRequest(runner, {
        endpoint: music ? 'fal-ai/ace-step' : 'fal-ai/stable-audio-3/small/sfx/text-to-audio',
        input: {
          ...(music ? { tags: prompt, lyrics: '[instrumental]' } : { prompt, output_format: 'wav' }),
          duration: Number(duration.value),
        },
        signal, status,
      })
      if (!data || signal.aborted) return
      if (!data.audio?.url) throw Error('Missing audio file. Check the result in Queue.')
      await showAudio(await readResult(data.audio.url, signal), signal, {
        origin: music ? 'Generated instrumental · ACE Step' : 'Generated sound effect · Stable Audio',
      })
    })
    $('[data-example]').onclick = () =>
      action(async (signal) => {
        const result = await fetch('./examples/openfal-voice.wav', { signal })
        if (!result.ok) throw Error('The sample could not load.')
        await showAudio(await result.blob(), signal, { origin: 'Example · Kokoro voice' })
        if (!signal.aborted) status('Example · Kokoro voice · ' + getSelection.duration.toFixed(2) + ' seconds')
      })
    $('[data-hosted]').textContent = 'Send to Whisper · paid key ↗'
    const file = $('[type=file]')
    run.onclick = loadFile
    file.onchange = () => {
      const blob = file.files[0]
      if (blob) action((signal) => showAudio(blob, signal))
      file.value = ''
    }
    $('[data-info]').textContent =
      'Play to hear your edits. Download WAV and Send to Whisper use the same selection.'
    function setSound(settings) {
      sound.open = settings?.open ?? false
      kind.value = settings?.kind ?? 'effect'
      kind.onchange()
      description.value = settings?.description ?? ''
      duration.value = settings?.duration ?? '10'
    }
    function snapshot(tab = projectTab) {
      if (!getSelection) throw Error('Open a recording before saving.')
      return {
        ...getSelection.snapshot(), tab,
        sound: { open: sound.open, kind: kind.value, description: description.value, duration: duration.value },
      }
    }
    async function restore(saved, signal) {
      await showAudio(saved.blob, signal, { saved })
      if (signal.aborted) return
      setSound(saved.sound)
      projectTab = saved.tab
    }
    newProject = projectShelf(controls, 'Audio', {
      action: projectAction, status, snapshot: () => snapshot(), restore,
    })
    const reset = () => {
      const name = $('[aria-label="Project name"]')
      const title = name.value
      const previous = getSelection && snapshot(out.hidden ? 'json' : 'preview')
      asset?.abort()
      asset = null
      getSelection = null
      newProject()
      setSound()
      preview(true)
      if (!out.querySelector('[data-undo-reset]'))
        out.innerHTML = '<p>Choose a recording to view the waveform and select a range.</p>'
      if (previous) {
        const undo = document.createElement('button')
        undo.dataset.undoReset = ''
        undo.textContent = 'Undo reset'
        undo.onclick = () => projectAction(async (signal) => {
          await restore(previous, signal)
          if (!signal.aborted) name.value = title
        })
        out.append(undo)
      }
      describe({})
      status('Ready')
      $('[role=alert]').textContent = ''
    }
    $('[data-reset]').onclick = reset
    reset()
    if (input?.url)
      action(async (signal) => {
        status('Opening result…')
        await showAudio(await readResult(input.url, signal), signal)
      })
    else if (input?.blob) action((signal) => showAudio(input.blob, signal))
    else $('[data-example]').click()
  }
  if (mesh) {
    run.disabled = $('[data-reset]').disabled = true
    const start = async () => {
      const plugin = splats
        ? overrides.splats || (await import('./splat.js')).splatTool
        : overrides.mesh || (await import('./mesh.js')).meshTool
      if (closed) return
      if (plugin.contract !== 1 || !plugin.version) throw Error('Incompatible 3D viewer')
      run.disabled = $('[data-reset]').disabled = false
      disposeMesh = plugin.mount({
        $,
        out,
        controls,
        run,
        status,
        describe,
        action,
        input,
        runner,
        depthModel: overrides.depth,
      })
    }
    start().catch((e) => {
      if (closed) return
      controls.textContent = splats
        ? 'Reload the editor to try again, or open a model in the 3D models tab.'
        : 'You can still open a photo in the hosted Playground.'
      run.hidden = $('[data-reset]').hidden = true
      $('[data-info]').textContent = ''
      out.textContent = '3D preview unavailable on this device.'
      describe({ error: e.message })
      error(e)
    })
  }
  return () => {
    closed = true
    job?.abort()
    asset?.abort()
    engine.dispose()
    disposeMesh?.()
  }
}
