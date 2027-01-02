// The watcher of the process of our own: a worker thread that ends the process when the
// program that started it is gone. Only a thread can do that, the main one is blocked
// while it converts. Started by the process: new Worker(url, { workerData: process.ppid }).
import { workerData } from 'node:worker_threads';

const parentPid = workerData;

setInterval(() => {
    try {
        process.kill(parentPid, 0);
    } catch (error) {
        if (error && error.code === 'EPERM') { return; } // it lives; another user owns it
        process.kill(process.pid, 'SIGKILL');
    }
}, 500);
