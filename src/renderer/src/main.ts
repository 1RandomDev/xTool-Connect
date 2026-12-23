import { mount } from 'svelte';
import App from './App.svelte';
import './assets/app.css';

// A file dropped outside the upload area must not be opened by the window
window.addEventListener('dragover', event => event.preventDefault());
window.addEventListener('drop', event => event.preventDefault());

mount(App, { target: document.getElementById('app')! });
